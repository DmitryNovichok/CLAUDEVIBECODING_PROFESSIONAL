#!/bin/sh
# Install the optional system PDF renderer and smoke-test it with service privileges.
set -eu
APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SERVICE=${EGE_SERVICE:-ege-trainer}
if [ "$(id -u)" -ne 0 ]; then
    echo "Запустите установку PDF от root." >&2
    exit 1
fi

pdf_user=$(systemctl show --property=User --value "$SERVICE")
if [ -z "$pdf_user" ]; then pdf_user=trainer; fi
id "$pdf_user" >/dev/null
probe_pdf() {
    systemd-run --quiet --wait --pipe --collect --uid="$pdf_user" \
        --property="WorkingDirectory=$APP_DIR" --property=NoNewPrivileges=yes \
        --property=PrivateTmp=yes --property=ProtectHome=read-only \
        --property=ProtectSystem=full --property=RestrictSUIDSGID=yes \
        /usr/bin/python3 -c 'from assignment_pdf import render_pdf
pdf = render_pdf("Проверка", [[{"n": 1, "html": "<p>Проверка печати</p>", "attachments": []}]], lambda src: None)
if not pdf.startswith(b"%PDF-"): raise SystemExit("Не получен PDF")
print("Готово: учебная подборка сохранена в тестовый PDF.")'
}

browser_found=false
for name in google-chrome-stable google-chrome chromium-headless-shell chromium; do
    if command -v "$name" >/dev/null 2>&1; then browser_found=true; break; fi
done
if [ "$browser_found" = true ] && probe_pdf; then exit 0; fi

. /etc/os-release
case "$ID" in
    debian)
        apt-get update
        apt-get install -y --no-install-recommends chromium-headless-shell fonts-dejavu-core
        ;;
    ubuntu)
        if [ "$(dpkg --print-architecture)" != amd64 ]; then
            echo "Установите системный Chromium с песочницей для этой архитектуры, затем повторите проверку PDF." >&2
            exit 1
        fi
        package_dir=$(mktemp -d)
        trap 'rm -rf "$package_dir"' EXIT
        trap 'exit 1' HUP INT TERM
        apt-get update
        apt-get install -y --no-install-recommends ca-certificates curl
        curl --fail --location --proto '=https' --proto-redir '=https' --retry 2 \
            https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
            --output "$package_dir/google-chrome-stable.deb"
        chmod 755 "$package_dir"
        apt-get install -y --no-install-recommends "$package_dir/google-chrome-stable.deb" fonts-dejavu-core
        ;;
    *)
        echo "Установите системный Chrome или Chromium с песочницей и повторите проверку PDF." >&2
        exit 1
        ;;
esac
probe_pdf
