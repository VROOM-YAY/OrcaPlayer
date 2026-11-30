#!/bin/sh
# OrcaPlayer launcher for Linux (the menu entry runs this).
#
# OrcaPlayer's window is drawn by WebKitGTK. The .deb / .rpm list it as a dependency, but it
# can still be missing (installed with --nodeps, removed later, or an unusual distro). Without
# it the app cannot even start, so check first and say so: the Linux variant of the
# "WebView2 is missing" prompt on Windows. macOS always has WKWebView, so it needs no check.
#
# ORCA_SIMULATE_NO_WEBKITGTK=1 shows the prompt on a PC that has WebKitGTK.

APP=/usr/bin/orcaplayer
NAME=OrcaPlayer
DOWNLOAD_URL="https://webkitgtk.org/"

has_webkit() {
    [ "$ORCA_SIMULATE_NO_WEBKITGTK" = "1" ] && return 1
    # The exact answer: does the app's own loader find the library?
    if command -v ldd >/dev/null 2>&1; then
        out=$(ldd "$APP" 2>/dev/null)
        if [ -n "$out" ]; then
            echo "$out" | grep -q 'libwebkit2gtk-4\.1.*not found' && return 1
            echo "$out" | grep -q 'libwebkit2gtk-4\.1' && return 0
        fi
    fi
    if command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libwebkit2gtk-4\.1\.so\.0'; then
        return 0
    fi
    for dir in /usr/lib /usr/lib64 /usr/lib/x86_64-linux-gnu /usr/lib/aarch64-linux-gnu /usr/local/lib; do
        [ -e "$dir/libwebkit2gtk-4.1.so.0" ] && return 0
    done
    return 1
}

if has_webkit; then
    exec "$APP" "$@"
fi

# The package name and command differ per distro family.
install_hint=""
if [ -r /etc/os-release ]; then
    ids=$(. /etc/os-release; echo "$ID $ID_LIKE")
    case " $ids " in
        *" debian "*|*" ubuntu "*) install_hint="sudo apt install libwebkit2gtk-4.1-0" ;;
        *" fedora "*|*" rhel "*|*" centos "*) install_hint="sudo dnf install webkit2gtk4.1" ;;
        *" arch "*) install_hint="sudo pacman -S webkit2gtk-4.1" ;;
        *" suse "*|*" opensuse "*) install_hint="sudo zypper install libwebkit2gtk-4_1-0" ;;
    esac
fi

text="$NAME needs WebKitGTK, which is part of most Linux desktops, but is missing here."
[ -n "$install_hint" ] && text="$text

You can also install it with:
$install_hint"
text="$text

Open the download page now?"

echo "WebKitGTK (libwebkit2gtk-4.1) is not installed." >&2

answer=1
if command -v zenity >/dev/null 2>&1; then
    zenity --question --title="$NAME" --icon-name=dialog-warning --width=420 --text="$text" 2>/dev/null
    answer=$?
elif command -v kdialog >/dev/null 2>&1; then
    kdialog --title "$NAME" --warningyesno "$text" 2>/dev/null
    answer=$?
elif command -v yad >/dev/null 2>&1; then
    yad --title="$NAME" --image=dialog-warning --text="$text" --button=No:1 --button=Yes:0 2>/dev/null
    answer=$?
elif command -v xmessage >/dev/null 2>&1; then
    xmessage -center -buttons "Yes:0,No:1" -default Yes "$text" 2>/dev/null
    answer=$?
else
    # No dialog tool at all: say it on the terminal and as a notification.
    echo "$text" >&2
    command -v notify-send >/dev/null 2>&1 && notify-send -i dialog-warning "$NAME" "$NAME needs WebKitGTK, which is missing. ${install_hint:-See $DOWNLOAD_URL}"
fi

if [ "$answer" -eq 0 ] && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$DOWNLOAD_URL" >/dev/null 2>&1 &
fi
exit 1
