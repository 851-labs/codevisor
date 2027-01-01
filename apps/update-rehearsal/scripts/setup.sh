#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
kit="$1" published="$2" key="$3"
scripts="$(cd "$(dirname "$0")" && pwd)"
host=updates.codevisor.dev

rm -rf "$kit/feed"
node "$scripts/pack-update.mjs" "$kit/last-swift" "$key" "$kit/feed"
node "$scripts/pack-update.mjs" "$kit/new" "$key" "$kit/feed" "$(plutil -extract CFBundleVersion raw "$kit/last-swift/Contents/Info.plist")"

mkdir -p "$kit/tls"
cd "$kit/tls"
if [[ ! -f feed.pem ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Rehearsal" \
    -addext "basicConstraints=critical,CA:TRUE" -keyout ca.key -out ca.pem 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$host" -keyout feed.key -out feed.csr 2>/dev/null
  printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$host" >feed.ext
  openssl x509 -req -in feed.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile feed.ext \
    -out feed.pem 2>/dev/null
fi

is_trusted() { sudo security dump-trust-settings -d 2>/dev/null | grep -q ': Rehearsal$'; }
if ! is_trusted; then
  printf '#!/bin/bash\nsudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "%s"\n' \
    "$kit/tls/ca.pem" >"$kit/tls/trust.command"
  chmod +x "$kit/tls/trust.command"
  open "$kit/tls/trust.command"
  echo "Answer the administrator dialog on the screen"
  until is_trusted; do sleep 1; done
fi
for address in 127.0.0.1 ::1; do
  grep -q "^$address $host" /etc/hosts || echo "$address $host" | sudo tee -a /etc/hosts >/dev/null
done
sudo dscacheutil -flushcache

daemon=/Library/LaunchDaemons/rehearsal.feed.plist
sudo launchctl bootout system/rehearsal.feed 2>/dev/null || true
jq -n --arg log "$kit/feed.log" '{Label: "rehearsal.feed", RunAtLoad: true, KeepAlive: true,
  StandardOutPath: $log, StandardErrorPath: $log, ProgramArguments: $ARGS.positional}' \
  --args "$(command -v node)" "$scripts/feed.mjs" "$kit/feed" "$kit/tls/feed.pem" "$kit/tls/feed.key" |
  plutil -convert xml1 -o - - | sudo tee "$daemon" >/dev/null
sudo chown root:wheel "$daemon"
sudo launchctl bootstrap system "$daemon"
for _ in {1..20}; do
  curl -sf "https://$host/appcast-arm64.xml" >/dev/null && break
  sleep 0.5
done
curl -sSf "https://$host/appcast-arm64.xml" | grep '<sparkle:version>'

rm -rf /Applications/Codevisor.app
cp -cRp "$published" /Applications/Codevisor.app
codesign --verify --deep --strict /Applications/Codevisor.app
echo "Ready: $(plutil -extract CFBundleVersion raw /Applications/Codevisor.app/Contents/Info.plist) is installed"
