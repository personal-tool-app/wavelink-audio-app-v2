CREATE TABLE IF NOT EXISTS series (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    slug VARCHAR(255) NULL,
    description TEXT NULL,
    author_name VARCHAR(150) NULL,
    thumbnail_url VARCHAR(500) NULL,
    category_id INT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM('ACTIVE', 'HIDDEN', 'DELETED') NOT NULL DEFAULT 'ACTIVE',
    is_vip_only BOOLEAN NOT NULL DEFAULT FALSE,
    created_by INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_series_title (title),
    INDEX idx_series_slug (slug),
    INDEX idx_series_category (category_id),
    INDEX idx_series_created_by (created_by),
    INDEX idx_series_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS series_items (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    series_id INT UNSIGNED NOT NULL,
    audio_id INT UNSIGNED NOT NULL,
    sort_order INT NOT NULL DEFAULT 1,
    custom_title VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_series_item_audio (audio_id),
    INDEX idx_series_order (series_id, sort_order),
    CONSTRAINT fk_series_items_series FOREIGN KEY (series_id) REFERENCES series (id) ON DELETE CASCADE,
    CONSTRAINT fk_series_items_audio FOREIGN KEY (audio_id) REFERENCES youtube_videos (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
