// ==============================================================================
// WaveLink Audio App - Runtime Environment Configuration
// ------------------------------------------------------------------------------
// Để trống VITE_API_BASE_URL khi dùng cấu hình mặc định (Docker Nginx /api/v1 hoặc Localhost).
// Chỉ điền URL khi cần ghi đè động lúc runtime (ví dụ Static Hosting trỏ về Tunnel/API riêng).
// ==============================================================================
window.__ENV__ = {
  VITE_API_BASE_URL: "",
  STREAM_BASE_URL: "",
  AUDIO_ENGINE: "stream",
  GOOGLE_CLIENT_ID: "",
  APP_ENV: "production"
};
