#!/bin/bash
# ==============================================================================
# Script Triển Khai / Cập Nhật WaveLink Trên VPS Ubuntu (Docker Pull & Run)
#
# Mặc định đọc cấu hình từ `env.vps` (nếu trong env.vps có COMPOSE_PROFILES=fullstack
# sẽ tự động khởi chạy đủ 3 container: Frontend Nginx + Backend Go + MySQL 8).
#
# Cách dùng:
#   ./deploy/ubuntu-deploy.sh                 # Theo COMPOSE_PROFILES trong env.vps
#   ./deploy/ubuntu-deploy.sh --mode=fullstack # Ép chạy đủ 3 container
#   ./deploy/ubuntu-deploy.sh --mode=api       # Chỉ chạy Backend + MySQL
# ==============================================================================

set -euo pipefail

MODE="${1:-auto}"
ENV_FILE="env.vps"
COMPOSE_FILE="docker-compose.yml"

echo "================================================================================"
echo " 🚀 TRIỂN KHAI WAVELINK PRODUCTION TRÊN VPS UBUNTU (DOCKER)"
echo "================================================================================"

# ------------------------------------------------------------------------------
# 1. TỰ ĐỘNG CẤU HÌNH SWAP 2GB CHO VPS NHỎ (CHỐNG OOM KILLER)
# ------------------------------------------------------------------------------
TOTAL_SWAP=$(free -m | awk '/Swap:/ {print $2}')
if [ "$TOTAL_SWAP" -lt 1024 ]; then
    echo "⚠️  Swap hiện tại thấp ($TOTAL_SWAP MB). Tạo 2GB Swapfile bảo vệ RAM..."
    if [ ! -f /swapfile ]; then
        sudo fallocate -l 2G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048
        sudo chmod 600 /swapfile
        sudo mkswap /swapfile
        sudo swapon /swapfile
        echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab > /dev/null
        sudo sysctl vm.swappiness=10
        echo 'vm.swappiness=10' | sudo tee -a /etc/sysctl.conf > /dev/null
        echo "✅ Đã kích hoạt 2GB Swapfile!"
    fi
else
    echo "✅ Swap hiện tại: $TOTAL_SWAP MB"
fi

# ------------------------------------------------------------------------------
# 2. KIỂM TRA DOCKER & DOCKER COMPOSE PLUGIN
# ------------------------------------------------------------------------------
if ! command -v docker &> /dev/null; then
    echo "❌ Không tìm thấy Docker. Vui lòng cài đặt Docker & Docker Compose Plugin trước."
    exit 1
fi

# ------------------------------------------------------------------------------
# 3. KIỂM TRA FILE CẤU HÌNH env.vps
# ------------------------------------------------------------------------------
if [ ! -f "$ENV_FILE" ]; then
    if [ -f env.vps.example ]; then
        cp env.vps.example "$ENV_FILE"
        echo "⚠️  Đã tạo $ENV_FILE từ env.vps.example."
        echo "❗ Vui lòng sửa JWT_SECRET, MYSQL_PASSWORD, ADMIN_PASSWORD, ALLOWED_ORIGINS và tên image GHCR trong $ENV_FILE trước khi chạy lại!"
        exit 1
    else
        echo "❌ Không tìm thấy $ENV_FILE hoặc env.vps.example"
        exit 1
    fi
fi

get_env_val() {
    local key="$1"
    local default_val="${2:-}"
    local val
    val=$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '\r' | sed -E 's/^["'\'']|["'\'']$//g' || true)
    if [ -n "$val" ]; then
        echo "$val"
    else
        echo "$default_val"
    fi
}

CFG_PROFILES=$(get_env_val "COMPOSE_PROFILES" "")
GHCR_USER=$(get_env_val "GHCR_USERNAME" "")
GHCR_PASS=$(get_env_val "GHCR_TOKEN" "")
POT_URL=$(get_env_val "YTDLP_POT_PROVIDER_URL" "")
PROXY_URL=$(get_env_val "YTDLP_PROXY" "")

HAS_POT=false
HAS_WARP=false
EXTRA_LABEL=""
CFG_PROFILES_COMPACT=",${CFG_PROFILES// /},"
if [[ "$CFG_PROFILES_COMPACT" == *",pot,"* ]] || [[ -n "$POT_URL" ]]; then
    HAS_POT=true
    EXTRA_LABEL="${EXTRA_LABEL} + PO Token"
fi
if [[ "$CFG_PROFILES_COMPACT" == *",warp,"* ]] || [[ "$PROXY_URL" == *"warp:"* ]]; then
    HAS_WARP=true
    EXTRA_LABEL="${EXTRA_LABEL} + WARP Proxy"
fi

PROFILE_FLAG=""
if [[ "$MODE" == "--mode=fullstack" || "$MODE" == "fullstack" ]]; then
    PROFILE_FLAG="--profile fullstack"
    CFG_PROFILES="fullstack"
    if [ "$HAS_POT" = true ]; then
        PROFILE_FLAG="${PROFILE_FLAG} --profile pot"
        CFG_PROFILES="${CFG_PROFILES},pot"
    fi
    if [ "$HAS_WARP" = true ]; then
        PROFILE_FLAG="${PROFILE_FLAG} --profile warp"
        CFG_PROFILES="${CFG_PROFILES},warp"
    fi
    echo "⚙️  Chế độ: FULLSTACK (Frontend Nginx + Backend Go + MySQL${EXTRA_LABEL})"
elif [[ "$MODE" == "--mode=api" || "$MODE" == "api" ]]; then
    export COMPOSE_PROFILES=""
    CFG_PROFILES=""
    if [ "$HAS_POT" = true ]; then
        PROFILE_FLAG="${PROFILE_FLAG} --profile pot"
        CFG_PROFILES="${CFG_PROFILES:+${CFG_PROFILES},}pot"
    fi
    if [ "$HAS_WARP" = true ]; then
        PROFILE_FLAG="${PROFILE_FLAG} --profile warp"
        CFG_PROFILES="${CFG_PROFILES:+${CFG_PROFILES},}warp"
    fi
    echo "⚙️  Chế độ: API ONLY (Backend Go + MySQL${EXTRA_LABEL})"
else
    echo "⚙️  Chế độ: Theo COMPOSE_PROFILES trong $ENV_FILE (${CFG_PROFILES:-api-only})"
fi

# ------------------------------------------------------------------------------
# 4. ĐĂNG NHẬP GHCR (NẾU REPO PRIVATE VÀ CÓ BIẾN GHCR_TOKEN)
# ------------------------------------------------------------------------------
if [ -n "$GHCR_PASS" ] && [ -n "$GHCR_USER" ]; then
    echo "🔐 Đang đăng nhập ghcr.io với tài khoản $GHCR_USER..."
    echo "$GHCR_PASS" | docker login ghcr.io -u "$GHCR_USER" --password-stdin
fi

# ------------------------------------------------------------------------------
# 5. PULL PRE-BUILT IMAGES TỪ GHCR & KHỞI ĐỘNG CONTAINERS
# ------------------------------------------------------------------------------
echo "🐳 Đang kéo Docker Images từ Registry..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" $PROFILE_FLAG pull
echo "✅ Pull image thành công! Đang khởi động containers..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" $PROFILE_FLAG up -d --remove-orphans

echo "⏳ Đang đợi dịch vụ ổn định (8 giây)..."
sleep 8
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" $PROFILE_FLAG ps

FE_BIND=$(get_env_val "FRONTEND_BIND_IP" "127.0.0.1")
FE_PORT=$(get_env_val "FRONTEND_PORT" "8088")
BE_BIND=$(get_env_val "BACKEND_BIND_IP" "127.0.0.1")
BE_PORT=$(get_env_val "BACKEND_PORT" "8080")

echo "================================================================================"
echo " ✅ TRIỂN KHAI HOÀN TẤT!"
echo " • Backend Health:  http://${BE_BIND}:${BE_PORT}/health"
if [[ "$CFG_PROFILES" == *"fullstack"* ]]; then
    echo " • Frontend App:    http://${FE_BIND}:${FE_PORT}/"
    echo " • Reverse Proxy:   Trỏ Nginx/Caddy SSL tên miền của bạn vào http://${FE_BIND}:${FE_PORT}"
fi
echo "================================================================================"
