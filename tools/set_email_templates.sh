#!/bin/zsh
# Set the sign-in email templates (6-digit code) on the hosted Supabase project
# through the Management API, then read them back.
#
#   zsh tools/set_email_templates.sh <project-ref>
#
# Asks for a Supabase personal access token (supabase.com → Account → Access
# Tokens). The token is only kept in memory for this run; revoke it afterwards.
set -eu
REF=${1:?usage: zsh tools/set_email_templates.sh <project-ref>}
DIR=${0:A:h}/..
read -rs "TOKEN?Supabase access token (input hidden): "; echo
API="https://api.supabase.com/v1/projects/$REF/config/auth"

BODY=$(python3 - "$DIR/supabase/templates/code.html" <<'EOF'
import json, sys
html = open(sys.argv[1]).read()
subject = "Your Peekaboo code"
print(json.dumps({
    "mailer_subjects_magic_link": subject,
    "mailer_templates_magic_link_content": html,
    "mailer_subjects_confirmation": subject,
    "mailer_templates_confirmation_content": html,
    "mailer_otp_length": 6,
    "site_url": "https://shenhaichen.com/peekaboo/",
}))
EOF
)

echo "Updating templates…"
code=$(curl -s -o /tmp/peekaboo-auth-patch.json -w '%{http_code}' -X PATCH "$API" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "$BODY")
if [ "$code" != 200 ]; then
  echo "Supabase refused the update (HTTP $code):"; cat /tmp/peekaboo-auth-patch.json; echo
  rm -f /tmp/peekaboo-auth-patch.json; exit 1
fi
rm -f /tmp/peekaboo-auth-patch.json

echo "Reading back (no secrets printed):"
curl -s "$API" -H "Authorization: Bearer $TOKEN" | python3 -c '
import json, sys
d = json.load(sys.stdin)
for k in ["smtp_host", "smtp_admin_email", "site_url", "mailer_otp_length",
          "mailer_subjects_magic_link", "mailer_subjects_confirmation"]:
    print(f"  {k}: {d.get(k)}")
marker = "{{ .Token }}"
for k in ["mailer_templates_magic_link_content", "mailer_templates_confirmation_content"]:
    has = marker in (d.get(k) or "")
    print(f"  {k} has the code: {has}")
'
unset TOKEN
echo "Done. Revoke the access token now if you don't need it (Account → Access Tokens)."
