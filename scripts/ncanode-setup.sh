#!/usr/bin/env bash
# NCANode — проверка подписей ЭЦП НУЦ РК для «Подтвердить через ЭЦП» (server/ecp.js). Отдельная служба на Java,
# слушает только сам сервер (127.0.0.1:14579). Вызывается из install-server.sh; можно запустить и отдельно под root.
# Списки отозванных сертификатов (CRL) не скачиваются — они занимают сотни мегабайт памяти; отзыв проверяется
# запросом в OCSP НУЦ при каждой проверке. Не ставить: NCANODE=0. Итог — строка NCANODE_OK=1 или NCANODE_OK=0.
set -uo pipefail
NCA_VER=3.5.1
NCA_SHA=04986bbbf6e087583bf8eb1040f13d473f4ead1e24d40dee265817c088b9b6c9
NCA_DIR=/opt/ncanode
NCA_JAR="$NCA_DIR/NCANode-$NCA_VER.jar"
NCA_HOME=/var/lib/ncanode

if [ "${NCANODE:-1}" = 0 ]; then echo "NCANode не ставится (NCANODE=0)"; echo "NCANODE_OK=0"; exit 0; fi
fail() { echo "NCANode: $* — проверка через ЭЦП останется выключенной"; echo "NCANODE_OK=0"; exit 0; }

# Java 25 и unzip: NCANode 3.5 собран под Java 25
if ! java -version 2>&1 | grep -qE 'version "(2[5-9]|[3-9][0-9])'; then
  apt-get install -y -qq openjdk-25-jre-headless >/dev/null || fail "не удалось поставить Java 25"
fi
command -v unzip >/dev/null || apt-get install -y -qq unzip >/dev/null || fail "не удалось поставить unzip"
JAVA="$(command -v java)"

id ncanode >/dev/null 2>&1 || useradd --system --home "$NCA_HOME" --shell /usr/sbin/nologin ncanode
install -d -m 750 -o ncanode -g ncanode "$NCA_HOME"
install -d -m 755 "$NCA_DIR"
if [ ! -f "$NCA_JAR" ]; then
  tmp="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$tmp/n.zip" "https://github.com/ncanode-kz/NCANode/releases/download/$NCA_VER/NCANode-$NCA_VER.zip" || { rm -rf "$tmp"; fail "не скачался выпуск $NCA_VER"; }
  # архив сверяется с известной суммой: подменённый файл не запустится
  echo "$NCA_SHA  $tmp/n.zip" | sha256sum -c --quiet - || { rm -rf "$tmp"; fail "контрольная сумма архива не совпала"; }
  unzip -q -o "$tmp/n.zip" "NCANode-$NCA_VER.jar" -d "$tmp" && install -m 644 "$tmp/NCANode-$NCA_VER.jar" "$NCA_JAR"
  rm -rf "$tmp"
  [ -f "$NCA_JAR" ] || fail "в архиве нет NCANode-$NCA_VER.jar"
  # прежние версии больше не нужны
  find "$NCA_DIR" -maxdepth 1 -name 'NCANode-*.jar' ! -name "NCANode-$NCA_VER.jar" -delete
fi

cat > /etc/systemd/system/ncanode.service <<UNIT
[Unit]
Description=NCANode — проверка подписей ЭЦП для Ovi
After=network-online.target
Wants=network-online.target

[Service]
User=ncanode
Group=ncanode
WorkingDirectory=$NCA_HOME
Environment=SERVER_ADDRESS=127.0.0.1
Environment=NCANODE_PORT=14579
Environment=NCANODE_CACHE_DIR=$NCA_HOME/cache
Environment=NCANODE_CRL_ENABLED=false
Environment=NCANODE_CA_CRL_ENABLED=false
# маленький сервер: память Java урезана (замер — около 160 МБ), сайт важнее
ExecStart=$JAVA -Xms32m -Xmx128m -XX:+UseSerialGC -XX:MaxMetaspaceSize=110m -XX:ReservedCodeCacheSize=32m -XX:TieredStopAtLevel=1 -Xss512k -jar $NCA_JAR
Restart=on-failure
RestartSec=10
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$NCA_HOME
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
CapabilityBoundingSet=
AmbientCapabilities=
MemoryHigh=260M
MemoryMax=320M
TasksMax=128

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q ncanode
systemctl restart ncanode
# Java поднимается до минуты
for i in $(seq 1 45); do
  curl -fs -m 3 http://127.0.0.1:14579/actuator/health 2>/dev/null | grep -q '"status":"UP"' && { echo "NCANode $NCA_VER работает"; echo "NCANODE_OK=1"; exit 0; }
  sleep 2
done
fail "служба не ответила за 90 секунд (journalctl -u ncanode -n 30)"
