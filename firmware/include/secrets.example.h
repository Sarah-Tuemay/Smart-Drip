// Copy this file to secrets.h and fill in your values. secrets.h is not committed to git.
#pragma once

#define WIFI_SSID "your-wifi-name"
#define WIFI_PASSWORD "your-wifi-password"

// The computer running the backend, on the same WiFi. Find its IP with `ipconfig` (Windows) or `ip a` (Linux).
// Do NOT use localhost: for the ESP32, localhost is the ESP32 itself.
#define SERVER_URL "http://192.168.1.50:3000/api"

// Must match DEVICE_KEY in backend/.env
#define DEVICE_KEY "change-me-device-key"
