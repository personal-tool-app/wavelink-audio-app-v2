package series

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"audio-app-backend/core/domain"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupSeriesTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to open sqlite: %v", err)
	}
	if err := db.AutoMigrate(
		&domain.User{},
		&domain.Category{},
		&domain.Tag{},
		&domain.Audio{},
		&domain.Episode{},
		&domain.ListeningProgress{},
		&domain.Series{},
		&domain.SeriesItem{},
	); err != nil {
		t.Fatalf("failed to migrate: %v", err)
	}
	return db
}

func setupSeriesRouter(db *gorm.DB, userID uint, role string) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		if userID > 0 {
			c.Set("userID", userID)
			c.Set("userRole", role)
		}
		c.Next()
	})
	v1 := r.Group("/api/v1")
	NewHandler(db).RegisterRoutes(v1)
	return r
}

func TestSeriesOwnershipAndOrdering(t *testing.T) {
	db := setupSeriesTestDB(t)

	userA := domain.User{Username: "userA", Email: "usera@test.local", Role: domain.RoleUser, Membership: domain.MembershipFree}
	userB := domain.User{Username: "userB", Email: "userb@test.local", Role: domain.RoleUser, Membership: domain.MembershipFree}
	guest := domain.User{Username: "guest", Email: "guest@test.local", Role: domain.RoleGuest, IsGuest: true, Membership: domain.MembershipFree}
	admin := domain.User{Username: "admin", Email: "admin@test.local", Role: domain.RoleAdmin, Membership: domain.MembershipVIP}
	db.Create(&userA)
	db.Create(&userB)
	db.Create(&guest)
	db.Create(&admin)

	cat := domain.Category{Name: "Tiên Hiệp", Slug: "tien-hiep"}
	db.Create(&cat)

	a1 := domain.Audio{YoutubeVideoID: "vidA0000001", YoutubeURL: "https://youtube.com/watch?v=vidA0000001", Title: "Truyện Tập 1", Author: "Kênh A", TotalDurationSeconds: 1800, CategoryID: cat.ID, Status: domain.StatusActive, CreatedBy: userA.ID}
	a2 := domain.Audio{YoutubeVideoID: "vidA0000002", YoutubeURL: "https://youtube.com/watch?v=vidA0000002", Title: "Truyện Tập 2", Author: "Kênh A", TotalDurationSeconds: 2400, CategoryID: cat.ID, Status: domain.StatusActive, CreatedBy: userA.ID}
	b1 := domain.Audio{YoutubeVideoID: "vidB0000001", YoutubeURL: "https://youtube.com/watch?v=vidB0000001", Title: "Video của B", Author: "Kênh B", TotalDurationSeconds: 1200, CategoryID: cat.ID, Status: domain.StatusActive, CreatedBy: userB.ID}
	db.Create(&a1)
	db.Create(&a2)
	db.Create(&b1)
	db.Create(&domain.Episode{AudioID: a1.ID, EpisodeNumber: 1, Title: "Tập 1", StartSeconds: 0, EndSeconds: 1800, DurationSeconds: 1800})
	db.Create(&domain.Episode{AudioID: a2.ID, EpisodeNumber: 1, Title: "Tập 1", StartSeconds: 0, EndSeconds: 2400, DurationSeconds: 2400})

	// 1. Guest cannot create series
	rGuest := setupSeriesRouter(db, guest.ID, domain.RoleGuest)
	body, _ := json.Marshal(map[string]interface{}{"title": "Guest Series", "audioIds": []uint{a1.ID}})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/series", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	rGuest.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for guest create series, got %d: %s", w.Code, w.Body.String())
	}

	// 2. UserA cannot include UserB's video (anti-playlist rule)
	rA := setupSeriesRouter(db, userA.ID, domain.RoleUser)
	body, _ = json.Marshal(map[string]interface{}{"title": "Mixed Series", "audioIds": []uint{a1.ID, b1.ID}})
	req = httptest.NewRequest(http.MethodPost, "/api/v1/series", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	rA.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when userA tries to include userB's video, got %d: %s", w.Code, w.Body.String())
	}

	// 3. UserA creates series with a2, a1 (reversed order initially)
	body, _ = json.Marshal(map[string]interface{}{
		"title":    "Bộ Truyện Tiên Hiệp",
		"audioIds": []uint{a2.ID, a1.ID},
	})
	req = httptest.NewRequest(http.MethodPost, "/api/v1/series", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	rA.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 for userA create series, got %d: %s", w.Code, w.Body.String())
	}
	var createResp struct {
		Data domain.Series `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &createResp)
	seriesID := createResp.Data.ID
	if createResp.Data.TotalParts != 2 || createResp.Data.TotalDurationSeconds != 4200 {
		t.Fatalf("unexpected created series stats: %+v", createResp.Data)
	}

	// 4. UserB cannot update or reorder UserA's series
	rB := setupSeriesRouter(db, userB.ID, domain.RoleUser)
	updBody, _ := json.Marshal(map[string]interface{}{"title": "Hijacked"})
	req = httptest.NewRequest(http.MethodPut, "/api/v1/series/1", bytes.NewReader(updBody))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	rB.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when userB edits userA's series, got %d", w.Code)
	}

	// 5. UserA reorders to a1 -> a2 with customTitle
	reorderBody, _ := json.Marshal(map[string]interface{}{
		"items": []map[string]interface{}{
			{"audioId": a1.ID, "customTitle": "Tập 1: Khởi đầu"},
			{"audioId": a2.ID, "customTitle": "Tập 2: Đột phá"},
		},
	})
	req = httptest.NewRequest(http.MethodPut, "/api/v1/series/1/items/reorder", bytes.NewReader(reorderBody))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	rA.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 on reorder, got %d: %s", w.Code, w.Body.String())
	}

	// Verify GetSeriesByID returns ordered items
	req = httptest.NewRequest(http.MethodGet, "/api/v1/series/1", nil)
	w = httptest.NewRecorder()
	rA.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 on get series, got %d", w.Code)
	}
	var detailResp struct {
		Data domain.Series `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &detailResp)
	if len(detailResp.Data.Items) != 2 || detailResp.Data.Items[0].AudioID != a1.ID || detailResp.Data.Items[0].SortOrder != 1 || detailResp.Data.Items[0].CustomTitle != "Tập 1: Khởi đầu" {
		t.Fatalf("unexpected ordered items: %+v", detailResp.Data.Items)
	}

	// 6. Admin can manage & add any video (even b1) or update series
	rAdmin := setupSeriesRouter(db, admin.ID, domain.RoleAdmin)
	addBody, _ := json.Marshal(map[string]interface{}{"audioIds": []uint{b1.ID}})
	req = httptest.NewRequest(http.MethodPost, "/api/v1/series/1/items", bytes.NewReader(addBody))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	rAdmin.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin adding item to series %d, got %d: %s", seriesID, w.Code, w.Body.String())
	}

	// 7. Unassigned list for UserA should now be empty (both a1 and a2 are assigned)
	req = httptest.NewRequest(http.MethodGet, "/api/v1/series/unassigned", nil)
	w = httptest.NewRecorder()
	rA.ServeHTTP(w, req)
	var unResp struct {
		Data struct {
			Items []domain.Audio `json:"items"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &unResp)
	if len(unResp.Data.Items) != 0 {
		t.Fatalf("expected 0 unassigned audios for userA, got %d", len(unResp.Data.Items))
	}
}
