package series

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"audio-app-backend/core/domain"
	"audio-app-backend/core/logic"
	"audio-app-backend/server/middleware"
	"audio-app-backend/server/response"

	"github.com/gin-gonic/gin"
	"github.com/samber/lo"
	"gorm.io/gorm"
)

type Handler struct {
	db *gorm.DB
}

func NewHandler(db *gorm.DB) *Handler {
	return &Handler{db: db}
}

func (h *Handler) RegisterRoutes(rg *gin.RouterGroup) {
	s := rg.Group("/series")
	{
		s.GET("", h.ListSeries)
		s.GET("/unassigned", middleware.RequireAuth(), h.ListUnassignedAudios)
		s.GET("/:id", h.GetSeriesByID)
		s.POST("", middleware.RequireAuth(), h.CreateSeries)
		s.PUT("/:id", middleware.RequireAuth(), h.UpdateSeries)
		s.DELETE("/:id", middleware.RequireAuth(), h.DeleteSeries)
		s.POST("/:id/items", middleware.RequireAuth(), h.AddSeriesItems)
		s.DELETE("/:id/items/:audioId", middleware.RequireAuth(), h.RemoveSeriesItem)
		s.PUT("/:id/items/reorder", middleware.RequireAuth(), h.ReorderSeriesItems)
	}
}

func (h *Handler) loadAuthUser(c *gin.Context) (domain.User, bool) {
	userID := middleware.GetCurrentUserID(c)
	if userID == 0 {
		response.Unauthorized(c, "Vui lòng đăng nhập để thực hiện thao tác này")
		return domain.User{}, false
	}
	var u domain.User
	if err := h.db.First(&u, userID).Error; err != nil {
		response.Unauthorized(c, "Không tìm thấy thông tin người dùng")
		return domain.User{}, false
	}
	if u.IsGuest || u.Role == domain.RoleGuest {
		response.Forbidden(c, "Tài khoản khách không thể tạo hoặc chỉnh sửa bộ truyện. Vui lòng đăng nhập!")
		return domain.User{}, false
	}
	return u, true
}

func (h *Handler) loadOptionalUser(c *gin.Context) domain.User {
	userID := middleware.GetCurrentUserID(c)
	if userID == 0 {
		return domain.User{Role: domain.RoleGuest, IsGuest: true, Membership: domain.MembershipFree}
	}
	var u domain.User
	if err := h.db.First(&u, userID).Error; err != nil {
		return domain.User{Role: domain.RoleGuest, IsGuest: true, Membership: domain.MembershipFree}
	}
	return u
}

func canManageSeries(u domain.User, s domain.Series) bool {
	if u.Role == domain.RoleAdmin {
		return true
	}
	return u.ID > 0 && !u.IsGuest && s.CreatedBy == u.ID
}

// ListSeries returns paginated or full list of series with aggregated part/episode/duration stats.
func (h *Handler) ListSeries(c *gin.Context) {
	currentUser := h.loadOptionalUser(c)
	search := strings.TrimSpace(c.Query("search"))
	catIDStr := strings.TrimSpace(c.Query("categoryId"))
	statusFilter := strings.TrimSpace(c.Query("status"))
	myOnly := c.Query("my") == "true" || statusFilter == "my"
	createdByStr := strings.TrimSpace(c.Query("createdBy"))

	page := 1
	if p, err := strconv.Atoi(strings.TrimSpace(c.Query("page"))); err == nil && p >= 1 {
		page = p
	}
	limit := 20
	isAll := c.Query("all") == "true"
	if l, err := strconv.Atoi(strings.TrimSpace(c.Query("limit"))); err == nil && l > 0 {
		limit = l
		if limit > 200 {
			limit = 200
		}
	}

	query := h.db.Model(&domain.Series{}).Preload("Category")

	if myOnly {
		if currentUser.ID == 0 || currentUser.IsGuest {
			response.Unauthorized(c, "Vui lòng đăng nhập để xem bộ truyện của bạn")
			return
		}
		query = query.Where("series.created_by = ?", currentUser.ID)
	} else if createdByStr != "" {
		if uid, err := strconv.ParseUint(createdByStr, 10, 32); err == nil && uid > 0 {
			query = query.Where("series.created_by = ?", uid)
		}
	}

	// Non-admin public listing only sees ACTIVE series unless viewing own series in my=true
	if currentUser.Role != domain.RoleAdmin && !myOnly {
		query = query.Where("series.status = ?", domain.StatusActive)
	} else if statusFilter != "" && statusFilter != "my" && statusFilter != "all" {
		query = query.Where("series.status = ?", strings.ToUpper(statusFilter))
	}

	if search != "" {
		likePattern := "%" + search + "%"
		query = query.Where("series.title LIKE ? OR series.author_name LIKE ?", likePattern, likePattern)
	}
	if catIDStr != "" {
		if catID, err := strconv.ParseUint(catIDStr, 10, 32); err == nil && catID > 0 {
			query = query.Where("series.category_id = ?", catID)
		}
	}

	var totalCount int64
	if err := query.Count(&totalCount).Error; err != nil {
		response.Internal(c, "Lỗi đếm danh sách bộ truyện: "+err.Error())
		return
	}

	query = query.Order("series.updated_at DESC, series.id DESC")
	if !isAll {
		query = query.Offset((page - 1) * limit).Limit(limit)
	}

	var list []domain.Series
	if err := query.Find(&list).Error; err != nil {
		response.Internal(c, "Lỗi truy vấn danh sách bộ truyện: "+err.Error())
		return
	}

	enriched := h.enrichSeriesList(list, currentUser.ID)

	totalPages := 1
	if !isAll && limit > 0 {
		totalPages = int((totalCount + int64(limit) - 1) / int64(limit))
		if totalPages < 1 {
			totalPages = 1
		}
	}

	response.OK(c, gin.H{
		"items": enriched,
		"pagination": gin.H{
			"page":       page,
			"limit":      limit,
			"total":      totalCount,
			"totalPages": totalPages,
		},
	}, nil)
}

// ListUnassignedAudios returns imported YouTube audios not yet belonging to any series.
// Regular users only see their own imported audios (no grabbing other users' videos).
func (h *Handler) ListUnassignedAudios(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}

	search := strings.TrimSpace(c.Query("search"))
	createdByStr := strings.TrimSpace(c.Query("createdBy"))
	limit := 100
	if l, err := strconv.Atoi(strings.TrimSpace(c.Query("limit"))); err == nil && l > 0 && l <= 500 {
		limit = l
	}

	query := h.db.Model(&domain.Audio{}).
		Preload("Category").
		Where("youtube_videos.status = ?", domain.StatusActive).
		Where("NOT EXISTS (SELECT 1 FROM series_items si WHERE si.audio_id = youtube_videos.id)")

	if currentUser.Role != domain.RoleAdmin {
		query = query.Where("youtube_videos.created_by = ?", currentUser.ID)
	} else if createdByStr != "" {
		if uid, err := strconv.ParseUint(createdByStr, 10, 32); err == nil && uid > 0 {
			query = query.Where("youtube_videos.created_by = ?", uid)
		}
	}

	if search != "" {
		like := "%" + search + "%"
		query = query.Where("youtube_videos.title LIKE ? OR youtube_videos.author_name LIKE ? OR youtube_videos.youtube_video_id LIKE ?", like, like, like)
	}

	var audios []domain.Audio
	if err := query.Order("youtube_videos.created_at DESC").Limit(limit).Find(&audios).Error; err != nil {
		response.Internal(c, "Lỗi tải danh sách video chưa gom bộ: "+err.Error())
		return
	}

	if len(audios) > 0 {
		audioIDs := lo.Map(audios, func(a domain.Audio, _ int) uint { return a.ID })
		type epCnt struct {
			AudioID uint
			Cnt     int
		}
		var epCounts []epCnt
		h.db.Model(&domain.Episode{}).Select("audio_id, COUNT(*) as cnt").Where("audio_id IN ?", audioIDs).Group("audio_id").Scan(&epCounts)
		cntMap := make(map[uint]int, len(epCounts))
		for _, r := range epCounts {
			cntMap[r.AudioID] = r.Cnt
		}
		for i := range audios {
			audios[i].TotalEpisodes = cntMap[audios[i].ID]
			if audios[i].TotalEpisodes == 0 {
				audios[i].TotalEpisodes = 1
			}
			audios[i].FormattedDuration = logic.FormatDuration(audios[i].TotalDurationSeconds)
			if audios[i].Category != nil {
				audios[i].CategoryName = audios[i].Category.Name
			}
		}
	}

	response.OK(c, gin.H{"items": audios}, nil)
}

// GetSeriesByID returns full series details, ordered items with their audios & episodes, and user resume state.
func (h *Handler) GetSeriesByID(c *gin.Context) {
	id := c.Param("id")
	currentUser := h.loadOptionalUser(c)

	var s domain.Series
	if err := h.db.Preload("Category").First(&s, id).Error; err != nil {
		response.NotFound(c, "Không tìm thấy bộ truyện")
		return
	}

	if s.Status != domain.StatusActive && !canManageSeries(currentUser, s) {
		response.NotFound(c, "Bộ truyện hiện không khả dụng")
		return
	}

	var rawItems []domain.SeriesItem
	if err := h.db.Where("series_id = ?", s.ID).Order("sort_order ASC, id ASC").Find(&rawItems).Error; err != nil {
		response.Internal(c, "Lỗi tải danh sách tập của bộ truyện")
		return
	}

	audioIDs := lo.Map(rawItems, func(it domain.SeriesItem, _ int) uint { return it.AudioID })
	audioMap := make(map[uint]domain.Audio)
	if len(audioIDs) > 0 {
		var audios []domain.Audio
		q := h.db.Preload("Category").Preload("Tags").Where("id IN ?", audioIDs)
		if !canManageSeries(currentUser, s) {
			q = q.Where("status = ?", domain.StatusActive)
		}
		if err := q.Find(&audios).Error; err == nil {
			var allEps []domain.Episode
			h.db.Where("audio_id IN ?", audioIDs).Order("episode_number ASC").Find(&allEps)
			epsByAudio := lo.GroupBy(allEps, func(e domain.Episode) uint { return e.AudioID })

			var progByEp map[uint]domain.ListeningProgress
			if currentUser.ID > 0 {
				var progs []domain.ListeningProgress
				h.db.Where("user_id = ? AND audio_id IN ?", currentUser.ID, audioIDs).Find(&progs)
				progByEp = lo.KeyBy(progs, func(p domain.ListeningProgress) uint { return p.EpisodeID })
			}

			for _, a := range audios {
				eps := epsByAudio[a.ID]
				freeLimit := 1
				if a.FreeEpisodesCount != nil {
					freeLimit = *a.FreeEpisodesCount
				}
				var audioProgs []domain.ListeningProgress
				for j := range eps {
					if progByEp != nil {
						if p, ok := progByEp[eps[j].ID]; ok {
							eps[j].Completed = p.Completed
							eps[j].ProgressPercent = p.ProgressPercent
							eps[j].PositionSeconds = p.PositionSeconds
							audioProgs = append(audioProgs, p)
						}
					}
					if (a.IsVIPOnly || s.IsVIPOnly) && (freeLimit == 0 || eps[j].EpisodeNumber > freeLimit) {
						eps[j].IsVIP = true
					}
					effectiveAudio := a
					if s.IsVIPOnly {
						effectiveAudio.IsVIPOnly = true
					}
					canAccess, _ := logic.CanAccessEpisode(currentUser, effectiveAudio, eps[j])
					eps[j].IsLocked = !canAccess
				}
				a.Episodes = eps
				a.TotalEpisodes = len(eps)
				a.FormattedDuration = logic.FormatDuration(a.TotalDurationSeconds)
				a.TagNames = lo.Map(a.Tags, func(t domain.Tag, _ int) string { return t.Name })
				if a.Category != nil {
					a.CategoryName = a.Category.Name
				}
				resume := logic.CalculateResumeState(a, eps, audioProgs)
				a.LastPositionSeconds = resume.LastPositionSeconds
				a.ProgressPercent = resume.ProgressPercent
				a.FormattedPosition = resume.FormattedPosition
				a.CurrentEpisodeID = resume.CurrentEpisodeID
				a.CurrentEpisodeNumber = resume.CurrentEpisodeNumber
				a.SeriesID = s.ID
				a.SeriesTitle = s.Title
				audioMap[a.ID] = a
			}
		}
	}

	activeItems := make([]domain.SeriesItem, 0, len(rawItems))
	totalDuration := 0
	totalEpisodes := 0
	var latestResumeTime time.Time
	var resumeAudioID, resumeEpID uint
	var resumePartNum, resumePos int

	for _, it := range rawItems {
		aud, ok := audioMap[it.AudioID]
		if !ok {
			continue
		}
		aud.SeriesOrder = it.SortOrder
		it.Audio = &aud
		activeItems = append(activeItems, it)
		totalDuration += aud.TotalDurationSeconds
		epCnt := aud.TotalEpisodes
		if epCnt <= 0 {
			epCnt = 1
		}
		totalEpisodes += epCnt
		if s.ThumbnailURL == "" && aud.ThumbnailURL != "" {
			s.ThumbnailURL = aud.ThumbnailURL
		}
		if s.Author == "" && aud.Author != "" {
			s.Author = aud.Author
		}
	}

	// Determine latest listening position across all items in the series
	if currentUser.ID > 0 && len(activeItems) > 0 {
		activeAudioIDs := lo.Map(activeItems, func(it domain.SeriesItem, _ int) uint { return it.AudioID })
		var latestProg domain.ListeningProgress
		if err := h.db.Where("user_id = ? AND audio_id IN ?", currentUser.ID, activeAudioIDs).
			Order("updated_at DESC").First(&latestProg).Error; err == nil {
			latestResumeTime = latestProg.UpdatedAt
			resumeAudioID = latestProg.AudioID
			resumeEpID = latestProg.EpisodeID
			resumePos = latestProg.PositionSeconds
			for _, it := range activeItems {
				if it.AudioID == resumeAudioID {
					resumePartNum = it.SortOrder
					break
				}
			}
		}

		// Compute overall series progress percent by duration listened
		var allProgs []domain.ListeningProgress
		h.db.Where("user_id = ? AND audio_id IN ?", currentUser.ID, activeAudioIDs).Find(&allProgs)
		progByEpID := lo.KeyBy(allProgs, func(p domain.ListeningProgress) uint { return p.EpisodeID })
		listenedSec := 0
		for _, it := range activeItems {
			if it.Audio == nil {
				continue
			}
			for _, ep := range it.Audio.Episodes {
				if p, ok := progByEpID[ep.ID]; ok {
					if p.Completed || p.ProgressPercent >= 95 {
						listenedSec += ep.DurationSeconds
					} else {
						listenedSec += p.PositionSeconds
					}
				}
			}
		}
		if totalDuration > 0 {
			pct := float64(listenedSec) * 100.0 / float64(totalDuration)
			if pct > 100 {
				pct = 100
			}
			s.ProgressPercent = pct
		}
	}
	_ = latestResumeTime

	if resumeAudioID == 0 && len(activeItems) > 0 && activeItems[0].Audio != nil {
		resumeAudioID = activeItems[0].AudioID
		resumePartNum = activeItems[0].SortOrder
		if len(activeItems[0].Audio.Episodes) > 0 {
			resumeEpID = activeItems[0].Audio.Episodes[0].ID
		}
	}

	if s.Category != nil {
		s.CategoryName = s.Category.Name
	}
	s.Items = activeItems
	s.TotalParts = len(activeItems)
	s.TotalEpisodes = totalEpisodes
	s.TotalDurationSeconds = totalDuration
	s.FormattedDuration = logic.FormatDuration(totalDuration)
	s.CurrentAudioID = resumeAudioID
	s.CurrentEpisodeID = resumeEpID
	s.CurrentPartNumber = resumePartNum
	s.LastPositionSeconds = resumePos

	if len(audioIDs) > 0 {
		var viewCount int64
		h.db.Model(&domain.ListeningProgress{}).
			Where("audio_id IN ? AND progress_percent >= 15.0", audioIDs).
			Distinct("user_id").
			Count(&viewCount)
		s.ViewCount = viewCount
	}

	response.OK(c, s, nil)
}

type seriesItemInput struct {
	AudioID     uint   `json:"audioId" binding:"required"`
	SortOrder   int    `json:"sortOrder"`
	CustomTitle string `json:"customTitle"`
}

type createSeriesRequest struct {
	Title        string            `json:"title" binding:"required"`
	Description  string            `json:"description"`
	Author       string            `json:"author"`
	ThumbnailURL string            `json:"thumbnailUrl"`
	CategoryID   uint              `json:"categoryId"`
	IsVIPOnly    bool              `json:"isVipOnly"`
	AudioIDs     []uint            `json:"audioIds"`
	Items        []seriesItemInput `json:"items"`
}

func (h *Handler) CreateSeries(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}

	var req createSeriesRequest
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Title) == "" {
		response.BadRequest(c, "Tên bộ truyện không được để trống")
		return
	}

	itemsInput := req.Items
	if len(itemsInput) == 0 && len(req.AudioIDs) > 0 {
		for idx, aid := range req.AudioIDs {
			itemsInput = append(itemsInput, seriesItemInput{
				AudioID:   aid,
				SortOrder: idx + 1,
			})
		}
	}

	// Deduplicate input audioIds preserving order
	seenAudio := make(map[uint]bool, len(itemsInput))
	uniqueItems := make([]seriesItemInput, 0, len(itemsInput))
	for _, it := range itemsInput {
		if it.AudioID == 0 || seenAudio[it.AudioID] {
			continue
		}
		seenAudio[it.AudioID] = true
		uniqueItems = append(uniqueItems, it)
	}

	audioIDs := lo.Map(uniqueItems, func(it seriesItemInput, _ int) uint { return it.AudioID })
	var targetAudios []domain.Audio
	if len(audioIDs) > 0 {
		if err := h.db.Where("id IN ?", audioIDs).Find(&targetAudios).Error; err != nil {
			response.Internal(c, "Lỗi kiểm tra danh sách video")
			return
		}
		if len(targetAudios) != len(audioIDs) {
			response.BadRequest(c, "Một hoặc nhiều video không tồn tại")
			return
		}

		// Ownership check: non-admin can only group their own imported audios
		if currentUser.Role != domain.RoleAdmin {
			for _, a := range targetAudios {
				if a.CreatedBy != currentUser.ID {
					response.Forbidden(c, "Bạn chỉ có thể gom các video do chính bạn nhập vào bộ truyện")
					return
				}
			}
		}

		// Check if any audio already belongs to a series
		var existingItem domain.SeriesItem
		if err := h.db.Where("audio_id IN ?", audioIDs).First(&existingItem).Error; err == nil {
			response.BadRequest(c, fmt.Sprintf("Video #%d đã thuộc một bộ truyện khác", existingItem.AudioID))
			return
		}
	}

	audioByID := lo.KeyBy(targetAudios, func(a domain.Audio) uint { return a.ID })
	thumb := strings.TrimSpace(req.ThumbnailURL)
	author := strings.TrimSpace(req.Author)
	catID := req.CategoryID
	if len(uniqueItems) > 0 {
		if firstAud, ok := audioByID[uniqueItems[0].AudioID]; ok {
			if thumb == "" {
				thumb = firstAud.ThumbnailURL
			}
			if author == "" {
				author = firstAud.Author
			}
			if catID == 0 {
				catID = firstAud.CategoryID
			}
		}
	}

	title := strings.TrimSpace(req.Title)
	newSeries := domain.Series{
		Title:        title,
		Slug:         logic.FormatSlug(title),
		Description:  strings.TrimSpace(req.Description),
		Author:       author,
		ThumbnailURL: thumb,
		CategoryID:   catID,
		Status:       domain.StatusActive,
		IsVIPOnly:    req.IsVIPOnly && currentUser.Role == domain.RoleAdmin,
		CreatedBy:    currentUser.ID,
	}

	err := h.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&newSeries).Error; err != nil {
			return err
		}
		for idx, it := range uniqueItems {
			si := domain.SeriesItem{
				SeriesID:    newSeries.ID,
				AudioID:     it.AudioID,
				SortOrder:   idx + 1,
				CustomTitle: strings.TrimSpace(it.CustomTitle),
			}
			if err := tx.Create(&si).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		response.Internal(c, "Lỗi tạo bộ truyện: "+err.Error())
		return
	}

	enriched := h.enrichSeriesList([]domain.Series{newSeries}, currentUser.ID)
	response.Created(c, enriched[0])
}

type updateSeriesRequest struct {
	Title        *string `json:"title"`
	Description  *string `json:"description"`
	Author       *string `json:"author"`
	ThumbnailURL *string `json:"thumbnailUrl"`
	CategoryID   *uint   `json:"categoryId"`
	Status       *string `json:"status"`
	IsVIPOnly    *bool   `json:"isVipOnly"`
}

func (h *Handler) UpdateSeries(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var s domain.Series
	if err := h.db.First(&s, id).Error; err != nil {
		response.NotFound(c, "Không tìm thấy bộ truyện")
		return
	}
	if !canManageSeries(currentUser, s) {
		response.Forbidden(c, "Bạn không có quyền chỉnh sửa bộ truyện của người khác")
		return
	}

	var req updateSeriesRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "Dữ liệu cập nhật không hợp lệ")
		return
	}

	updates := map[string]interface{}{}
	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t == "" {
			response.BadRequest(c, "Tên bộ truyện không được để trống")
			return
		}
		updates["title"] = t
		updates["slug"] = logic.FormatSlug(t)
	}
	if req.Description != nil {
		updates["description"] = strings.TrimSpace(*req.Description)
	}
	if req.Author != nil {
		updates["author_name"] = strings.TrimSpace(*req.Author)
	}
	if req.ThumbnailURL != nil {
		updates["thumbnail_url"] = strings.TrimSpace(*req.ThumbnailURL)
	}
	if req.CategoryID != nil {
		updates["category_id"] = *req.CategoryID
	}
	if req.Status != nil {
		st := strings.ToUpper(strings.TrimSpace(*req.Status))
		if st == domain.StatusActive || st == domain.StatusHidden {
			updates["status"] = st
		}
	}
	if req.IsVIPOnly != nil && currentUser.Role == domain.RoleAdmin {
		updates["is_vip_only"] = *req.IsVIPOnly
	}

	if len(updates) > 0 {
		if err := h.db.Model(&s).Updates(updates).Error; err != nil {
			response.Internal(c, "Lỗi cập nhật bộ truyện: "+err.Error())
			return
		}
	}

	h.db.Preload("Category").First(&s, s.ID)
	enriched := h.enrichSeriesList([]domain.Series{s}, currentUser.ID)
	response.OK(c, enriched[0], nil)
}

func (h *Handler) DeleteSeries(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var s domain.Series
	if err := h.db.First(&s, id).Error; err != nil {
		response.NotFound(c, "Không tìm thấy bộ truyện")
		return
	}
	if !canManageSeries(currentUser, s) {
		response.Forbidden(c, "Bạn không có quyền xóa bộ truyện của người khác")
		return
	}

	if err := h.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("series_id = ?", s.ID).Delete(&domain.SeriesItem{}).Error; err != nil {
			return err
		}
		return tx.Delete(&s).Error
	}); err != nil {
		response.Internal(c, "Lỗi xóa bộ truyện: "+err.Error())
		return
	}

	response.OK(c, gin.H{"deleted": true, "id": s.ID}, nil)
}

func (h *Handler) AddSeriesItems(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var s domain.Series
	if err := h.db.First(&s, id).Error; err != nil {
		response.NotFound(c, "Không tìm thấy bộ truyện")
		return
	}
	if !canManageSeries(currentUser, s) {
		response.Forbidden(c, "Bạn không có quyền chỉnh sửa bộ truyện của người khác")
		return
	}

	var req struct {
		AudioIDs []uint            `json:"audioIds"`
		Items    []seriesItemInput `json:"items"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "Dữ liệu không hợp lệ")
		return
	}

	itemsInput := req.Items
	if len(itemsInput) == 0 && len(req.AudioIDs) > 0 {
		for _, aid := range req.AudioIDs {
			itemsInput = append(itemsInput, seriesItemInput{AudioID: aid})
		}
	}
	if len(itemsInput) == 0 {
		response.BadRequest(c, "Vui lòng chọn ít nhất 1 video")
		return
	}

	seen := make(map[uint]bool, len(itemsInput))
	unique := make([]seriesItemInput, 0, len(itemsInput))
	for _, it := range itemsInput {
		if it.AudioID == 0 || seen[it.AudioID] {
			continue
		}
		seen[it.AudioID] = true
		unique = append(unique, it)
	}
	audioIDs := lo.Map(unique, func(it seriesItemInput, _ int) uint { return it.AudioID })

	var targetAudios []domain.Audio
	if err := h.db.Where("id IN ?", audioIDs).Find(&targetAudios).Error; err != nil {
		response.Internal(c, "Lỗi kiểm tra video")
		return
	}
	if len(targetAudios) != len(audioIDs) {
		response.BadRequest(c, "Một hoặc nhiều video không tồn tại")
		return
	}
	if currentUser.Role != domain.RoleAdmin {
		for _, a := range targetAudios {
			if a.CreatedBy != currentUser.ID {
				response.Forbidden(c, "Bạn chỉ có thể thêm video do chính bạn nhập")
				return
			}
		}
	}

	var existing domain.SeriesItem
	if err := h.db.Where("audio_id IN ?", audioIDs).First(&existing).Error; err == nil {
		response.BadRequest(c, fmt.Sprintf("Video #%d đã thuộc một bộ truyện khác", existing.AudioID))
		return
	}

	err := h.db.Transaction(func(tx *gorm.DB) error {
		var maxOrder int
		tx.Model(&domain.SeriesItem{}).Where("series_id = ?", s.ID).Select("COALESCE(MAX(sort_order), 0)").Scan(&maxOrder)
		for idx, it := range unique {
			si := domain.SeriesItem{
				SeriesID:    s.ID,
				AudioID:     it.AudioID,
				SortOrder:   maxOrder + idx + 1,
				CustomTitle: strings.TrimSpace(it.CustomTitle),
			}
			if err := tx.Create(&si).Error; err != nil {
				return err
			}
		}
		return tx.Model(&s).Update("updated_at", time.Now().UTC()).Error
	})
	if err != nil {
		response.Internal(c, "Lỗi thêm video vào bộ truyện: "+err.Error())
		return
	}

	h.renormalizeSeriesOrder(s.ID)
	response.OK(c, gin.H{"added": len(unique)}, nil)
}

func (h *Handler) RemoveSeriesItem(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	audioIDStr := c.Param("audioId")
	var s domain.Series
	if err := h.db.First(&s, id).Error; err != nil {
		response.NotFound(c, "Không tìm thấy bộ truyện")
		return
	}
	if !canManageSeries(currentUser, s) {
		response.Forbidden(c, "Bạn không có quyền chỉnh sửa bộ truyện của người khác")
		return
	}

	res := h.db.Where("series_id = ? AND audio_id = ?", s.ID, audioIDStr).Delete(&domain.SeriesItem{})
	if res.Error != nil {
		response.Internal(c, "Lỗi gỡ video khỏi bộ truyện")
		return
	}
	if res.RowsAffected == 0 {
		response.NotFound(c, "Video không nằm trong bộ truyện này")
		return
	}

	h.renormalizeSeriesOrder(s.ID)
	response.OK(c, gin.H{"removed": true}, nil)
}

func (h *Handler) ReorderSeriesItems(c *gin.Context) {
	currentUser, ok := h.loadAuthUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var s domain.Series
	if err := h.db.First(&s, id).Error; err != nil {
		response.NotFound(c, "Không tìm thấy bộ truyện")
		return
	}
	if !canManageSeries(currentUser, s) {
		response.Forbidden(c, "Bạn không có quyền sắp xếp bộ truyện của người khác")
		return
	}

	var req struct {
		Items []seriesItemInput `json:"items" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "Danh sách thứ tự không hợp lệ")
		return
	}

	var existing []domain.SeriesItem
	if err := h.db.Where("series_id = ?", s.ID).Order("sort_order ASC, id ASC").Find(&existing).Error; err != nil {
		response.Internal(c, "Lỗi tải danh sách tập hiện tại")
		return
	}
	existingByAudio := lo.KeyBy(existing, func(it domain.SeriesItem) uint { return it.AudioID })

	ordered := make([]domain.SeriesItem, 0, len(existing))
	used := make(map[uint]bool, len(existing))
	for _, inp := range req.Items {
		ex, ok := existingByAudio[inp.AudioID]
		if !ok || used[inp.AudioID] {
			continue
		}
		used[inp.AudioID] = true
		ex.CustomTitle = strings.TrimSpace(inp.CustomTitle)
		ordered = append(ordered, ex)
	}
	// Preserve any omitted items at the end in their previous relative order
	for _, ex := range existing {
		if !used[ex.AudioID] {
			ordered = append(ordered, ex)
		}
	}

	err := h.db.Transaction(func(tx *gorm.DB) error {
		for idx, it := range ordered {
			if err := tx.Model(&domain.SeriesItem{}).
				Where("id = ?", it.ID).
				Updates(map[string]interface{}{
					"sort_order":   idx + 1,
					"custom_title": it.CustomTitle,
				}).Error; err != nil {
				return err
			}
		}
		return tx.Model(&s).Update("updated_at", time.Now().UTC()).Error
	})
	if err != nil {
		response.Internal(c, "Lỗi cập nhật thứ tự tập: "+err.Error())
		return
	}

	response.OK(c, gin.H{"reordered": len(ordered)}, nil)
}

func (h *Handler) renormalizeSeriesOrder(seriesID uint) {
	var items []domain.SeriesItem
	if err := h.db.Where("series_id = ?", seriesID).Order("sort_order ASC, id ASC").Find(&items).Error; err != nil {
		return
	}
	_ = h.db.Transaction(func(tx *gorm.DB) error {
		for idx, it := range items {
			desired := idx + 1
			if it.SortOrder != desired {
				if err := tx.Model(&domain.SeriesItem{}).Where("id = ?", it.ID).Update("sort_order", desired).Error; err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func (h *Handler) enrichSeriesList(list []domain.Series, userID uint) []domain.Series {
	if len(list) == 0 {
		return list
	}
	seriesIDs := lo.Map(list, func(s domain.Series, _ int) uint { return s.ID })

	var items []domain.SeriesItem
	h.db.Where("series_id IN ?", seriesIDs).Order("sort_order ASC, id ASC").Find(&items)
	audioIDs := lo.Map(items, func(it domain.SeriesItem, _ int) uint { return it.AudioID })

	audioMap := make(map[uint]domain.Audio)
	epCountMap := make(map[uint]int)
	if len(audioIDs) > 0 {
		var audios []domain.Audio
		h.db.Select("id, title, author_name, thumbnail_url, duration_seconds, status").
			Where("id IN ? AND status = ?", audioIDs, domain.StatusActive).
			Find(&audios)
		audioMap = lo.KeyBy(audios, func(a domain.Audio) uint { return a.ID })

		type epRow struct {
			AudioID uint
			Cnt     int
		}
		var epRows []epRow
		h.db.Model(&domain.Episode{}).Select("audio_id, COUNT(*) as cnt").Where("audio_id IN ?", audioIDs).Group("audio_id").Scan(&epRows)
		for _, r := range epRows {
			epCountMap[r.AudioID] = r.Cnt
		}
	}

	itemsBySeries := lo.GroupBy(items, func(it domain.SeriesItem) uint { return it.SeriesID })

	type viewRow struct {
		AudioID uint
		UserID  uint
	}
	var viewRows []viewRow
	if len(audioIDs) > 0 {
		h.db.Model(&domain.ListeningProgress{}).
			Select("audio_id, user_id").
			Where("audio_id IN ? AND progress_percent >= 15.0", audioIDs).
			Scan(&viewRows)
	}
	viewUsersByAudio := make(map[uint]map[uint]bool)
	for _, vr := range viewRows {
		if viewUsersByAudio[vr.AudioID] == nil {
			viewUsersByAudio[vr.AudioID] = make(map[uint]bool)
		}
		viewUsersByAudio[vr.AudioID][vr.UserID] = true
	}

	for i := range list {
		s := &list[i]
		if s.Category != nil {
			s.CategoryName = s.Category.Name
		}
		sItems := itemsBySeries[s.ID]
		sort.Slice(sItems, func(a, b int) bool {
			if sItems[a].SortOrder != sItems[b].SortOrder {
				return sItems[a].SortOrder < sItems[b].SortOrder
			}
			return sItems[a].ID < sItems[b].ID
		})

		parts := 0
		totalEps := 0
		totalDur := 0
		uniqueViewers := make(map[uint]bool)
		for _, it := range sItems {
			aud, ok := audioMap[it.AudioID]
			if !ok {
				continue
			}
			parts++
			totalDur += aud.TotalDurationSeconds
			ec := epCountMap[aud.ID]
			if ec <= 0 {
				ec = 1
			}
			totalEps += ec
			if s.ThumbnailURL == "" && aud.ThumbnailURL != "" {
				s.ThumbnailURL = aud.ThumbnailURL
			}
			if s.Author == "" && aud.Author != "" {
				s.Author = aud.Author
			}
			for uid := range viewUsersByAudio[aud.ID] {
				uniqueViewers[uid] = true
			}
		}
		s.TotalParts = parts
		s.TotalEpisodes = totalEps
		s.TotalDurationSeconds = totalDur
		s.FormattedDuration = logic.FormatDuration(totalDur)
		s.ViewCount = int64(len(uniqueViewers))
	}

	return list
}
