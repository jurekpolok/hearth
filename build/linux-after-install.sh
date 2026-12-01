#!/bin/sh
set -eu
cat > /etc/xdg/autostart/hearth.desktop << 'EOF'
[Desktop Entry]
Type=Application
Version=1.0
Name=Hearth
Comment=A quiet screen for the room
Exec=hearth
Terminal=false
Categories=AudioVideo;
X-GNOME-Autostart-enabled=true
EOF
