#!/bin/bash
set -e
BASE=http://localhost:3000/api/v1

login() {
  curl -s -c - -X POST "$BASE/auth/login" -H "Content-Type: application/json" -d "{\"email\":\"$1\",\"password\":\"$2\"}" | grep access_token | awk '{print $NF}'
}

call() {
  local method=$1 path=$2 token=$3 body=$4
  if [ -z "$body" ]; then
    curl -s -X "$method" "$BASE$path" -H "Cookie: access_token=$token"
  else
    curl -s -X "$method" "$BASE$path" -H "Content-Type: application/json" -H "Cookie: access_token=$token" -d "$body"
  fi
}

echo ">>> Logging in all users..."
ADMIN=$(login "admin@example.com" "Admin123!")
SELLER=$(login "seller@example.com" "Seed123456!")
BUYER=$(login "buyer@example.com" "Seed123456!")
ACC=$(login "accountant@example.com" "Seed123456!")
SUPER=$(login "superadmin@example.com" "Seed123456!")
echo "    Done (auth.login x5)"

echo ""
echo ">>> user.profile.update"
call PATCH /users/me "$BUYER" '{"fullName":"Buyer Audit Test"}'
echo ""

echo ">>> user.password.change"
call PATCH /users/me/password "$BUYER" '{"currentPassword":"Seed123456!","newPassword":"Seed123456!"}'
echo ""

echo ">>> shop.bank_info.update"
call PATCH /shops/me/bank-info "$SELLER" '{"bankName":"Vietcombank","accountNumber":"0011004012345","accountName":"NGUYEN VAN SELLER"}'
echo ""

echo ">>> inventory.slip.create"
SLIP_RES=$(call POST /inventory/slips "$SELLER" '{"type":"IN","items":[{"sku":"MOUSE-001","quantity":2,"unitCost":5}]}')
echo "$SLIP_RES" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('message','ERROR: '+str(d)))"
SLIP_ID=$(echo "$SLIP_RES" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('data',{}).get('id',''))" 2>/dev/null || echo "")

if [ -n "$SLIP_ID" ] && [ "$SLIP_ID" != "" ]; then
  echo ">>> inventory.slip.approve (slip: $SLIP_ID)"
  call POST "/inventory/slips/$SLIP_ID/approve" "$SELLER" ""
  echo ""
fi

echo ""
echo ">>> wallet.pin.request_otp"
call POST /wallet/pin/request-otp "$SELLER" ""
echo ""

echo ">>> wallet.transfer (will fail without PIN - that's ok, tests audit path)"
call POST /wallet/transfer "$SELLER" '{"email":"buyer@example.com","amount":1,"pin":"123456"}'
echo ""

echo ">>> promo.create"
PROMO_RES=$(call POST /promotions "$SELLER" '{"name":"Audit Test Promo","type":"PERCENT","discountValue":10,"scopeType":"TARGETED","skus":["MOUSE-001"],"startAt":"2026-08-01T00:00:00Z","endAt":"2026-08-31T23:59:59Z"}')
echo "$PROMO_RES" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('message','ERROR: '+str(d)))"
PROMO_ID=$(echo "$PROMO_RES" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('data',{}).get('id',''))" 2>/dev/null || echo "")

if [ -n "$PROMO_ID" ] && [ "$PROMO_ID" != "" ]; then
  echo ">>> admin.promo.approve"
  call POST "/admin/promotions/$PROMO_ID/approve" "$ADMIN" ""
  echo ""
fi

echo ""
echo ">>> admin.user.lock (buyer)"
BUYER_ID=$(call GET /users/me "$BUYER" "" | python3 -c "import sys,json; print(json.load(sys.stdin)['data']['id'])")
call POST "/admin/users/$BUYER_ID/lock" "$ADMIN" ""
echo ""

echo ">>> admin.user.unlock (buyer)"
call POST "/admin/users/$BUYER_ID/unlock" "$ADMIN" ""
echo ""

echo ">>> auth.logout (admin)"
call POST /auth/logout "$ADMIN" ""
echo ""

echo ""
echo "=== Checking audit log ==="
sleep 1
echo "Actions recorded today:"
call GET "/admin/audit-logs?pageSize=50" "$ADMIN" "" | python3 -c "
import sys, json
d = json.load(sys.stdin)
items = d.get('data', {}).get('items', [])
from collections import Counter
counts = Counter(i['action'] for i in items)
for action, n in sorted(counts.items(), key=lambda x: -x[1]):
    print(f'  {n:3}  {action}')
"
