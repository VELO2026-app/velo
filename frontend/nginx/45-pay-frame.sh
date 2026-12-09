#!/bin/sh
# FE-379: the payment page of velpay lives on its own origin (the `pay` domain
# of the instance) and is shown in an iframe, so the Content-Security-Policy of
# nginx.conf lists it in frame-src. The origin is an instance value: DOMAIN_PAY
# of the container, a bare host as DOMAIN_API is (`pay.example.com`, with a port
# only for a stand). Unset or empty -> the frame-src stays as it is. A value
# that is not a bare host is ignored with a warning: it must never break the
# start of nginx nor put anything but one source into a header.
set -eu
conf="${PAY_FRAME_CONF:-/etc/nginx/conf.d/00-velo-pay-frame.conf}"
host="${DOMAIN_PAY:-}"
if [ -z "$host" ]; then
  exit 0
fi
case "$host" in
  *[!A-Za-z0-9.:-]* | .* | -* | *..* )
    echo "45-pay-frame: DOMAIN_PAY is not a bare host, frame-src is left as it was"
    exit 0
    ;;
esac
cat > "$conf" <<CONF
map \$uri \$velo_pay_frame_src {
    default "https://$host";
}
CONF
echo "45-pay-frame: frame-src of the payment page -> https://$host"
