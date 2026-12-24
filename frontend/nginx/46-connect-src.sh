#!/bin/sh
# The instance's sources in the Content-Security-Policy of nginx.conf, one set
# per option that talks to hosts of its own, each under its option (BE-308,
# BE-422; it was 46-posthog.sh, FE-491):
#   - posthog: the app sends session recordings and heatmaps to PostHog's
#     address (POSTHOG_HOST) and reads the project's configuration from it.
#     PostHog's cloud reads that configuration from a second host of its
#     region (eu.i.posthog.com -> eu-assets.i.posthog.com), listed too. No
#     script source: the app bundles PostHog's code (platform/posthog.ts).
#   - stream: the call of a session talks to the service that holds it, on one
#     of the domains of the connected ones (STREAM_CALLS_DOMAINS, joined by
#     commas); a service may show a frame of its own, so they are in frame-src
#     too.
#
# An option off -> its variables are not read: the variables of a
# switched-off option carry the machine's literal, never a value (protocol
# 5.2.3). A value that is not what its option needs (https://<bare
# host>[/path] for PostHog; bare lowercase hosts, `*.` in front allowed, for the
# calls) is left out with a warning: it must never break the start of nginx nor put anything but
# sources into a header. Nothing to list -> the conf is not touched.
set -eu

conf="${CONNECT_SRC_CONF:-/etc/nginx/conf.d/00-velo-connect-src.conf}"
sources=""
frames=""
asked=""

if [ "${OPTION_POSTHOG:-}" = "true" ]; then
  asked="yes"
  url="${POSTHOG_HOST:-}"
  host=""
  case "$url" in
    https://*)
      rest="${url#https://}"
      host="${rest%%/*}"
      case "$host" in
        '' | *[!A-Za-z0-9.:-]* | .* | -* | *..* )
          echo "46-connect-src: POSTHOG_HOST has no bare host, PostHog is left out of connect-src"
          host=""
          ;;
      esac
      ;;
    *)
      echo "46-connect-src: POSTHOG_HOST is not an https address, PostHog is left out of connect-src"
      ;;
  esac
  if [ -n "$host" ]; then
    sources="https://$host"
    case "$host" in
      us.i.posthog.com | eu.i.posthog.com) sources="$sources https://${host%%.*}-assets.i.posthog.com" ;;
    esac
  fi
fi

if [ "${OPTION_STREAM:-}" = "true" ]; then
  asked="yes"
  # No globbing: `*.example.com` is a value, not a pattern of files.
  set -f
  IFS=','
  for domain in ${STREAM_CALLS_DOMAINS:-}; do
    case "${domain#\*.}" in
      '' | *[!a-z0-9.-]* | .* | -* | *..* | *. )
        echo "46-connect-src: a domain of STREAM_CALLS_DOMAINS is not a bare lowercase host, it is left out"
        ;;
      *)
        frames="${frames:+$frames }https://$domain"
        ;;
    esac
  done
  unset IFS
  set +f
  if [ -z "$frames" ]; then
    echo "46-connect-src: STREAM_CALLS_DOMAINS has no host, the calls are left out"
  else
    sources="${sources:+$sources }$frames"
  fi
fi

if [ -z "$sources" ]; then
  if [ -n "$asked" ]; then
    echo "46-connect-src: no source, connect-src is left as it was"
  fi
  exit 0
fi

cat > "$conf" <<CONF
map \$uri \$velo_connect_src {
    default "$sources";
}
map \$uri \$velo_stream_frame_src {
    default "$frames";
}
CONF
echo "46-connect-src: connect-src of the instance -> $sources"
