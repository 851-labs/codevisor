# Sourced: fonts_from FOLDER lets what starts next find the fonts of this folder and no others, so that pictures have the
# same emoji on every distribution.
fonts_from() {
    mkdir -p build
    printf '<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">\n<fontconfig><dir>%s</dir><cachedir>%s</cachedir></fontconfig>\n' \
        "$1" "$PWD/build/fonts-cache" >build/fonts.conf
    export FONTCONFIG_FILE="$PWD/build/fonts.conf"
}
