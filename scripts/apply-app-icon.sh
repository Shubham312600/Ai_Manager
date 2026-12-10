#!/usr/bin/env bash
set -euo pipefail

SRC_IMG="${1:-src/assets/images/ai_manager_icon_1796919358606.jpg}"
BG_COLOR="#050914"
RES_DIR="android/app/src/main/res"

if [ ! -f "$SRC_IMG" ]; then
  echo "Source icon not found: $SRC_IMG"
  exit 1
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

# 1. Normalize source to 1024x1024 PNG and make any solid white outer corners transparent
convert "$SRC_IMG" \
  -resize 1024x1024^ -gravity center -extent 1024x1024 \
  -alpha set -fuzz 14% \
  -fill none -draw "color 0,0 floodfill" \
  -fill none -draw "color 1023,0 floodfill" \
  -fill none -draw "color 0,1023 floodfill" \
  -fill none -draw "color 1023,1023 floodfill" \
  "$TMP_DIR/clean_rgba.png"

# Also trim any transparent margin slightly and re-center neatly at 1024x1024
convert "$TMP_DIR/clean_rgba.png" -trim +repage \
  -resize 1024x1024 -background none -gravity center -extent 1024x1024 \
  "$TMP_DIR/icon_1024_transparent.png"

# Export web/PWA favicon & UI brand icon (512x512 transparent rounded icon)
mkdir -p public
convert "$TMP_DIR/icon_1024_transparent.png" -resize 512x512 "public/app-icon.png"

# Create dark-backed master for Android adaptive & legacy icons
convert -size 1024x1024 "xc:${BG_COLOR}" \
  "$TMP_DIR/icon_1024_transparent.png" -gravity center -composite \
  "$TMP_DIR/icon_1024_dark.png"

# Generate all Android densities
# Adaptive foreground: 108dp canvas; artwork fitted at 60% (64.8dp) so complete rounded icon
# fits cleanly inside both circle (72dp) and squircle adaptive masks without edge clipping.
declare -A LEGACY_SIZES=(
  [mdpi]=48
  [hdpi]=72
  [xhdpi]=96
  [xxhdpi]=144
  [xxxhdpi]=192
)

declare -A FOREGROUND_SIZES=(
  [mdpi]=108
  [hdpi]=162
  [xhdpi]=216
  [xxhdpi]=324
  [xxxhdpi]=432
)

for density in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  LSIZE="${LEGACY_SIZES[$density]}"
  FSIZE="${FOREGROUND_SIZES[$density]}"
  OUT_DIR="${RES_DIR}/mipmap-${density}"
  mkdir -p "$OUT_DIR"

  # 1) Legacy ic_launcher.png (full icon fitted cleanly on dark background)
  INNER_LEGACY=$(( LSIZE * 94 / 100 ))
  convert -size "${LSIZE}x${LSIZE}" "xc:${BG_COLOR}" \
    \( "$TMP_DIR/icon_1024_transparent.png" -resize "${INNER_LEGACY}x${INNER_LEGACY}" \) \
    -gravity center -composite \
    "${OUT_DIR}/ic_launcher.png"

  # 2) Legacy ic_launcher_round.png (circular mask, artwork scaled to 80% so full border fits inside circle)
  INNER_ROUND=$(( LSIZE * 80 / 100 ))
  HALF=$(( LSIZE / 2 ))
  convert -size "${LSIZE}x${LSIZE}" "xc:${BG_COLOR}" \
    \( "$TMP_DIR/icon_1024_transparent.png" -resize "${INNER_ROUND}x${INNER_ROUND}" \) \
    -gravity center -composite \
    \( -size "${LSIZE}x${LSIZE}" xc:black -fill white -draw "circle ${HALF},${HALF} ${HALF},0" \) \
    -alpha off -compose CopyOpacity -composite \
    "${OUT_DIR}/ic_launcher_round.png"

  # 3) Adaptive ic_launcher_foreground.png (108dp canvas, artwork at 54% so full icon + neon border fits inside circle & squircle safe zone)
  INNER_FG=$(( FSIZE * 54 / 100 ))
  convert -size "${FSIZE}x${FSIZE}" xc:none \
    \( "$TMP_DIR/icon_1024_transparent.png" -resize "${INNER_FG}x${INNER_FG}" \) \
    -gravity center -composite \
    "${OUT_DIR}/ic_launcher_foreground.png"
done

echo "Generated Android launcher icons (mdpi..xxxhdpi) and public/app-icon.png successfully."
