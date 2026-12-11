package external

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ParseProxyURL validates an optional outbound proxy URL (http, https, socks5, socks5h)
// and normalizes its scheme. Returns (nil, nil) when raw is empty.
func ParseProxyURL(raw string) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if strings.ContainsAny(trimmed, "\r\n") {
		return nil, fmt.Errorf("invalid proxy URL: contains control characters")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid proxy URL: %w", err)
	}
	scheme := strings.ToLower(strings.TrimSpace(parsed.Scheme))
	switch scheme {
	case "http", "https", "socks5", "socks5h":
		parsed.Scheme = scheme
	default:
		return nil, fmt.Errorf("unsupported proxy scheme %q", parsed.Scheme)
	}
	if strings.TrimSpace(parsed.Host) == "" {
		return nil, fmt.Errorf("invalid proxy URL: missing host")
	}
	return parsed, nil
}

// MaskProxyURL returns a log-safe representation of raw with any password redacted.
func MaskProxyURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "<invalid-proxy>"
	}
	return parsed.Redacted()
}

// NewProxyTransport returns an http.Transport configured with the parsed proxy URL (or environment proxy when empty).
func NewProxyTransport(rawProxy string) (*http.Transport, error) {
	parsed, err := ParseProxyURL(rawProxy)
	if err != nil {
		return nil, err
	}
	proxyFn := http.ProxyFromEnvironment
	if parsed != nil {
		proxyFn = http.ProxyURL(parsed)
	}
	return &http.Transport{
		Proxy:                 proxyFn,
		ResponseHeaderTimeout: 15 * time.Second,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   32,
		IdleConnTimeout:       90 * time.Second,
	}, nil
}

// NewProxyHTTPClient returns an http.Client using NewProxyTransport when valid, falling back to direct/env proxy on invalid input.
func NewProxyHTTPClient(rawProxy string, timeout time.Duration) *http.Client {
	transport, err := NewProxyTransport(rawProxy)
	if err != nil || transport == nil {
		return &http.Client{Timeout: timeout}
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
	}
}
