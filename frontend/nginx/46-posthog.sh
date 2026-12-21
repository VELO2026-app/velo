#!/bin/sh
# FE-491: with the option posthog on, the app sends session recordings and
# heatmaps to PostHog's address (POSTHOG_HOST) and reads the project's
# configuration from it, so the Content-Security-Policy of nginx.conf lists
# it in connect-src. PostHog's cloud reads that configuration from a second
# host of its region (eu.i.posthog.com -> eu-assets.i.posthog.com), listed
# too. No script source: the app bundles PostHog's code (platform/posthog.ts).
#
# The option off -> nothing is read: the variables of a switched-off option
# carry the machine's literal, never a value (protocol 5.2.3). An address
# that is not https://<bare host>[/path] is ignored with a warning: it must
# never break the start of nginx nor put anything but sources into a header.
set -eu
conf="${POSTHOG_CONF:-/etc/nginx/conf.d/00-velo-posthog.conf}"
if [ "${OPTION_POSTHOG:-}" != "true" ]; then
  exit 0
fi
url="${POSTHOG_HOST:-}"
case "$url" in
  https://*) rest="${url#https://}" ;;
  *)
    echo "46-posthog: POSTHOG_HOST is not an https address, connect-src is left as it was"
    exit 0
    ;;
esac
host="${rest%%/*}"
case "$host" in
  '' | *[!A-Za-z0-9.:-]* | .* | -* | *..* )
    echo "46-posthog: POSTHOG_HOST has no bare host, connect-src is left as it was"
    exit 0
    ;;
esac
sources="https://$host"
case "$host" in
  us.i.posthog.com | eu.i.posthog.com) sources="$sources https://${host%%.*}-assets.i.posthog.com" ;;
esac
cat > "$conf" <<CONF
map \$uri \$velo_posthog_src {
    default "$sources";
}
CONF
echo "46-posthog: connect-src of PostHog -> $sources"
