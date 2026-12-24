#!/usr/bin/env bash
# Creates the Android signing key ONCE and prints the four values to store as GitHub Actions secrets.
#
#   tools/android/make-keystore.sh [output-dir]
#
# Every future update of the app must be signed with this same key, or Android refuses it as
# "conflicts with an existing package". Keep motech.keystore and the passwords somewhere safe and backed up
# (a password manager plus an offline copy). GitHub secrets are write-only: you cannot read them back later.
# Never commit the keystore.
set -euo pipefail
OUT="${1:-.}"; KS="$OUT/motech.keystore"; ALIAS=motech
[ -e "$KS" ] && { echo "$KS already exists; refusing to overwrite a signing key." >&2; exit 1; }
command -v keytool >/dev/null || { echo "keytool not found: install a JDK (Java 17 or newer)." >&2; exit 1; }
read -r -s -p "Choose a keystore password (min 6 chars): " PW; echo
[ "${#PW}" -ge 6 ] || { echo "Too short." >&2; exit 1; }
keytool -genkeypair -v -keystore "$KS" -alias "$ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$PW" -keypass "$PW" -dname "CN=MoTech Energy, O=MoTech Electrical and Electronics Engineering Solutions, C=KE"
echo
echo "Created $KS. Add these in GitHub: Settings -> Secrets and variables -> Actions:"
echo "  ANDROID_KEYSTORE_BASE64   = the output of:  base64 -w0 $KS    (macOS: base64 -i $KS)"
echo "  ANDROID_KEYSTORE_PASSWORD = the password you just typed"
echo "  ANDROID_KEY_ALIAS         = $ALIAS"
echo "  ANDROID_KEY_PASSWORD      = the same password"
echo "Then back up $KS and the password before doing anything else."
