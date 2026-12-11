package config

import (
	"bufio"
	"log"
	"os"
	"strconv"
	"strings"
)

const (
	DefaultJWTSecret = "audio-library-super-secret-jwt-key-2026"
	DefaultMySQLDSN  = "root:310306@tcp(127.0.0.1:3306)/audio_app?charset=utf8mb4&parseTime=True&loc=Local"

	DefaultStandardAudioFormat = "bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a]/bestaudio[protocol^=http][protocol!*=m3u8]"
	DefaultHighAudioFormat     = "bestaudio[protocol^=http][protocol!*=m3u8][format_id!*=-drc][abr>=160]/bestaudio[protocol^=http][protocol!*=m3u8][format_id!*=-drc][acodec^=opus]/bestaudio[protocol^=http][protocol!*=m3u8][format_id!*=-drc]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=opus]/bestaudio[protocol^=http][protocol!*=m3u8]"
	DefaultHighM4AFormat       = "bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a][format_id!*=-drc]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a][format_id!*=-drc]/bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a]/bestaudio[protocol^=http][protocol!*=m3u8]"
	DefaultSaverAudioFormat    = "bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a][abr<=80]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a][abr<=80]/bestaudio[protocol^=http][protocol!*=m3u8][abr<=58]/bestaudio[protocol^=http][protocol!*=m3u8][abr<=80]/bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a]/bestaudio[protocol^=http][protocol!*=m3u8]"
	DefaultSaverM4AFormat      = "bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a][abr<=80]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a][abr<=80]/bestaudio[protocol^=http][protocol!*=m3u8][ext=m4a]/bestaudio[protocol^=http][protocol!*=m3u8][acodec^=mp4a]/bestaudio[protocol^=http][protocol!*=m3u8]"
)

type Config struct {
	AppEnv              string // "development", "staging", "production"
	Port                string
	GinMode             string // "release", "debug", "test"
	DBDriver            string
	DBSource            string
	JWTSecret           string
	StaticDir           string
	EpisodeBlockSec     int
	AllowedOrigins      string
	VietQRBankName      string
	VietQRAccountNumber string
	VietQRAccountName   string
	VietQRNotePrefix    string

	// Cấu hình cổng thanh toán payOS v2
	PayOSClientID    string
	PayOSAPIKey      string
	PayOSChecksumKey string
	PayOSReturnURL   string
	PayOSCancelURL   string

	// Cấu hình tài khoản Admin ban đầu khi khởi tạo dữ liệu
	AdminUsername string
	AdminEmail    string
	AdminPassword string
	SeedData      bool

	// Connection Pool Optimization (Đặc biệt tối ưu cho Cloud MySQL Aiven/Render/Ubuntu)
	DBMaxOpenConns           int
	DBMaxIdleConns           int
	DBConnMaxLifetimeMinutes int
	DBConnMaxIdleTimeMinutes int

	// Direct Audio Stream Proxy configuration
	StreamPort                 string
	StreamTokenSecret          string
	StreamTokenTTLMinutes      int
	StreamURLTTLMinutes        int
	StreamMaxConcurrentPerUser int
	StreamMaxConcurrentExtract int
	StreamChunkSizeBytes       int64
	YtDlpPath                  string
	YtDlpCookiesFile           string
	YtDlpPotProviderURL        string
	YtDlpProxy                 string
	StreamAudioFormat          string
	StreamHighAudioFormat      string
	StreamHighM4AFormat        string
	StreamSaverAudioFormat     string
	StreamSaverM4AFormat       string
	StreamDefaultQuality       string
	StreamBaseURL              string
	TrustedProxies             string
}

func (c *Config) IsProduction() bool {
	return strings.EqualFold(c.AppEnv, "production")
}

func (c *Config) HasPayOS() bool {
	return strings.TrimSpace(c.PayOSClientID) != "" &&
		strings.TrimSpace(c.PayOSAPIKey) != "" &&
		strings.TrimSpace(c.PayOSChecksumKey) != ""
}

// loadDotEnv đọc file .env ở thư mục hiện tại hoặc thư mục backend nếu có
func loadDotEnv() {
	paths := []string{".env", "backend/.env", "../.env"}
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			parts := strings.SplitN(line, "=", 2)
			if len(parts) == 2 {
				k := strings.TrimSpace(parts[0])
				v := strings.TrimSpace(parts[1])
				// Chỉ set nếu chưa có trong os.Env
				if os.Getenv(k) == "" {
					os.Setenv(k, v)
				}
			}
		}
		f.Close()
		break
	}
}

func Load() *Config {
	loadDotEnv()

	appEnv := getEnv("APP_ENV", "development")
	port := getEnv("PORT", "8080")
	ginMode := getEnv("GIN_MODE", "")
	dbDriver := getEnv("DB_DRIVER", "mysql")
	dbSource := getEnv("DB_SOURCE", "")
	if dbSource == "" {
		if strings.EqualFold(dbDriver, "sqlite") {
			dbSource = "audio_library.db"
		} else {
			dbSource = DefaultMySQLDSN
		}
	} else if strings.EqualFold(dbDriver, "sqlite") && dbSource == DefaultMySQLDSN {
		dbSource = "audio_library.db"
	}
	jwtSecret := getEnv("JWT_SECRET", DefaultJWTSecret)
	staticDir := getEnv("STATIC_DIR", "../frontend")
	allowedOrigins := getEnv("ALLOWED_ORIGINS", "*")

	// Đọc EPISODE_BLOCK_SECONDS (khớp với .env.example) và fallback sang EPISODE_BLOCK_SEC
	blockSecStr := os.Getenv("EPISODE_BLOCK_SECONDS")
	if blockSecStr == "" {
		blockSecStr = getEnv("EPISODE_BLOCK_SEC", "14400")
	}
	blockSec, err := strconv.Atoi(blockSecStr)
	if err != nil || blockSec <= 0 {
		blockSec = 14400
	}

	cfg := &Config{
		AppEnv:              appEnv,
		Port:                port,
		GinMode:             ginMode,
		DBDriver:            dbDriver,
		DBSource:            dbSource,
		JWTSecret:           jwtSecret,
		StaticDir:           staticDir,
		EpisodeBlockSec:     blockSec,
		AllowedOrigins:      allowedOrigins,
		VietQRBankName:      getEnv("VIETQR_BANK_NAME", "MB Bank (Quân Đội)"),
		VietQRAccountNumber: getEnv("VIETQR_ACCOUNT_NUMBER", "0987654321"),
		VietQRAccountName:   getEnv("VIETQR_ACCOUNT_NAME", "COMIC AUDIO HUB"),
		VietQRNotePrefix:    getEnv("VIETQR_NOTE_PREFIX", "VIP"),
		PayOSClientID:       getEnv("PAYOS_CLIENT_ID", ""),
		PayOSAPIKey:         getEnv("PAYOS_API_KEY", ""),
		PayOSChecksumKey:    getEnv("PAYOS_CHECKSUM_KEY", ""),
		PayOSReturnURL:      getEnv("PAYOS_RETURN_URL", "http://localhost:3000/membership?payment=success"),
		PayOSCancelURL:      getEnv("PAYOS_CANCEL_URL", "http://localhost:3000/membership?payment=cancelled"),

		// Cấu hình tài khoản Admin khi seeding
		AdminUsername: getEnv("ADMIN_USERNAME", "admin123"),
		AdminEmail:    getEnv("ADMIN_EMAIL", "admin@audioapp.com"),
		AdminPassword: getEnv("ADMIN_PASSWORD", "admin123"),
		SeedData:      getEnvBool("SEED_DATA", true),

		// Thiết lập Connection Pool chuẩn hóa
		DBMaxOpenConns:           getEnvInt("DB_MAX_OPEN_CONNS", 25),
		DBMaxIdleConns:           getEnvInt("DB_MAX_IDLE_CONNS", 10),
		DBConnMaxLifetimeMinutes: getEnvInt("DB_CONN_MAX_LIFETIME_MINUTES", 15),
		DBConnMaxIdleTimeMinutes: getEnvInt("DB_CONN_MAX_IDLE_TIME_MINUTES", 3),

		// Direct Audio Stream Proxy
		StreamPort:                 getEnv("STREAM_PORT", "8081"),
		StreamTokenSecret:          getEnv("STREAM_TOKEN_SECRET", jwtSecret+":stream"),
		StreamTokenTTLMinutes:      getEnvInt("STREAM_TOKEN_TTL_MINUTES", 360),
		StreamURLTTLMinutes:        getEnvInt("STREAM_URL_TTL_MINUTES", 210),
		StreamMaxConcurrentPerUser: getEnvInt("STREAM_MAX_CONCURRENT_PER_USER", 4),
		StreamMaxConcurrentExtract: getEnvInt("STREAM_MAX_CONCURRENT_EXTRACT", 2),
		StreamChunkSizeBytes:       getEnvInt64("STREAM_CHUNK_SIZE_BYTES", 1*1024*1024),
		YtDlpPath:                  getEnv("YTDLP_PATH", "yt-dlp"),
		YtDlpCookiesFile:           getEnv("YTDLP_COOKIES_FILE", ""),
		YtDlpPotProviderURL:        getEnv("YTDLP_POT_PROVIDER_URL", ""),
		YtDlpProxy:                 getEnv("YTDLP_PROXY", ""),
		StreamAudioFormat:          getEnv("STREAM_AUDIO_FORMAT", DefaultStandardAudioFormat),
		StreamHighAudioFormat:      getEnv("STREAM_HIGH_AUDIO_FORMAT", DefaultHighAudioFormat),
		StreamHighM4AFormat:        getEnv("STREAM_HIGH_M4A_FORMAT", DefaultHighM4AFormat),
		StreamSaverAudioFormat:     getEnv("STREAM_SAVER_AUDIO_FORMAT", DefaultSaverAudioFormat),
		StreamSaverM4AFormat:       getEnv("STREAM_SAVER_M4A_FORMAT", DefaultSaverM4AFormat),
		StreamDefaultQuality:       NormalizeQualityEnv(getEnv("STREAM_DEFAULT_QUALITY", "saver")),
		StreamBaseURL:              strings.TrimRight(getEnv("STREAM_BASE_URL", ""), "/"),
		TrustedProxies:             getEnv("TRUSTED_PROXIES", ""),
	}

	// Kiểm tra an toàn: Nếu môi trường là Production, tuyệt đối cấm dùng JWT Secret mặc định
	if cfg.IsProduction() && (cfg.JWTSecret == DefaultJWTSecret || cfg.JWTSecret == "") {
		log.Fatal("LỖI BẢO MẬT PRODUCTION: Biến môi trường JWT_SECRET bắt buộc phải được cấu hình riêng và không được dùng khóa mặc định!")
	}

	return cfg
}

func getEnv(key, defaultVal string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return defaultVal
}

func getEnvInt(key string, defaultVal int) int {
	if val := os.Getenv(key); val != "" {
		if i, err := strconv.Atoi(val); err == nil && i > 0 {
			return i
		}
	}
	return defaultVal
}

func getEnvInt64(key string, defaultVal int64) int64 {
	if val := os.Getenv(key); val != "" {
		if i, err := strconv.ParseInt(val, 10, 64); err == nil && i > 0 {
			return i
		}
	}
	return defaultVal
}

// NormalizeQualityEnv normalizes an arbitrary stream quality string to saver, standard, or high.
func NormalizeQualityEnv(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "standard":
		return "standard"
	case "high":
		return "high"
	default:
		return "saver"
	}
}

func getEnvBool(key string, defaultVal bool) bool {
	if val := os.Getenv(key); val != "" {
		if b, err := strconv.ParseBool(val); err == nil {
			return b
		}
	}
	return defaultVal
}
