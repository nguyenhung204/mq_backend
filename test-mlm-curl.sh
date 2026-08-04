#!/bin/bash
# =============================================================================
# MLM Rank & Promotion Rules — Curl Test Script
# =============================================================================
# Prerequisites:
#   - Backend running at localhost:3000
#   - DB seeded with admin account (admin@example.com / Admin123!)
#   - TYPEORM_SYNC=true or mlm_rank_promotion_rules table created
#
# Usage:
#   chmod +x test-mlm-curl.sh
#   ./test-mlm-curl.sh
# =============================================================================

BASE="http://localhost:3000/api/v1"
COOKIE_FILE="/tmp/mq-mlm-test-cookies.txt"

echo "═══════════════════════════════════════════════════════════════"
echo " 1. LOGIN as Super Admin"
echo "═══════════════════════════════════════════════════════════════"
curl -s -c "$COOKIE_FILE" -X POST "$BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"superadmin@example.com","password":"Seed123456!"}' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 2. LIST RANK CONFIGS (existing 10 ranks)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/ranks" | jq '.data | length'
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/ranks" | jq '.data[-1]'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 3. CREATE NEW RANK 11"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X POST "$BASE/admin/mlm/ranks" \
  -H "Content-Type: application/json" \
  -d '{
    "rank": 11,
    "name": "Hoàng quan 4 sao",
    "teamPercent": 14,
    "referralPercent": 10,
    "globalFundTier": 10
  }' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 4. VERIFY RANK 11 EXISTS"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/ranks" | jq '.data | length'
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/ranks" | jq '.data[] | select(.rank == 11)'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 5. LIST PROMOTION RULES (should have 10 seeded)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/promotion-rules" | jq '.data | length'
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/promotion-rules" | jq '.data[-1]'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 6. CREATE PROMOTION RULE: Rank 10 → 11 (2 F1 at rank 10)"
echo "═══════════════════════════════════════════════════════════════"
RULE_RESPONSE=$(curl -s -b "$COOKIE_FILE" -X POST "$BASE/admin/mlm/promotion-rules" \
  -H "Content-Type: application/json" \
  -d '{
    "fromRank": 10,
    "toRank": 11,
    "mode": "f1_rank",
    "requiredF1Rank": 10,
    "count": 2
  }')
echo "$RULE_RESPONSE" | jq .
RULE_ID=$(echo "$RULE_RESPONSE" | jq -r '.data.id')
echo "Created rule ID: $RULE_ID"
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 7. UPDATE PROMOTION RULE (change count to 3)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/promotion-rules/$RULE_ID" \
  -H "Content-Type: application/json" \
  -d '{"count": 3}' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 8. VERIFY UPDATED RULE"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/promotion-rules" \
  | jq ".data[] | select(.id == $RULE_ID)"
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 9. DELETE PROMOTION RULE"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X POST "$BASE/admin/mlm/promotion-rules/$RULE_ID/delete" | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 10. VERIFY RULE DELETED"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/promotion-rules" | jq '.data | length'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 11. RE-CREATE RULE FOR COMMISSION TEST"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X POST "$BASE/admin/mlm/promotion-rules" \
  -H "Content-Type: application/json" \
  -d '{
    "fromRank": 10,
    "toRank": 11,
    "mode": "f1_rank",
    "requiredF1Rank": 10,
    "count": 2
  }' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 12. UPDATE RANK CONFIG (change rank 5 teamPercent)"
echo "═══════════════════════════════════════════════════════════════"
echo "Before:"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/ranks" | jq '.data[] | select(.rank == 5) | {rank, teamPercent, referralPercent}'

curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/ranks/5" \
  -H "Content-Type: application/json" \
  -d '{"teamPercent": 6.5}' | jq .

echo "After:"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/ranks" | jq '.data[] | select(.rank == 5) | {rank, teamPercent, referralPercent}'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 13. REVERT RANK 5 TEAM PERCENT"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/ranks/5" \
  -H "Content-Type: application/json" \
  -d '{"teamPercent": 6}' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 14. RECONCILE RANKS (batch - verify new rules are picked up)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X POST "$BASE/admin/mlm/ranks/reconcile" \
  -H "Content-Type: application/json" \
  -d '{"limit": 10}' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 15. COMMISSION REPORT (verify rates from DB)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/mlm/commissions/report" | jq '.data.gmv, .data.summary'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 16. DISABLE RANK 11 (test isActive filter)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/ranks/11" \
  -H "Content-Type: application/json" \
  -d '{"isActive": false}' | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 17. TRY SET USER TO DISABLED RANK (should fail)"
echo "═══════════════════════════════════════════════════════════════"
# Get first non-admin user ID
USER_ID=$(curl -s -b "$COOKIE_FILE" "$BASE/admin/users?page=1&pageSize=5" \
  | jq -r '.data[0].id // empty')
if [ -n "$USER_ID" ]; then
  curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/users/$USER_ID/rank" \
    -H "Content-Type: application/json" \
    -d '{"rank": 11}' | jq .
else
  echo "No users found to test"
fi
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 18. RE-ENABLE RANK 11 AND SET USER"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/ranks/11" \
  -H "Content-Type: application/json" \
  -d '{"isActive": true}' | jq .

if [ -n "$USER_ID" ]; then
  curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/users/$USER_ID/rank" \
    -H "Content-Type: application/json" \
    -d '{"rank": 11}' | jq .
fi
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 19. CLEANUP — DELETE RANK 11 CONFIG (optional)"
echo "═══════════════════════════════════════════════════════════════"
# Reset user rank first
if [ -n "$USER_ID" ]; then
  curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/users/$USER_ID/rank" \
    -H "Content-Type: application/json" \
    -d '{"rank": 1}' | jq .message
fi
# Disable rank 11 (no delete endpoint - just deactivate)
curl -s -b "$COOKIE_FILE" -X PATCH "$BASE/admin/mlm/ranks/11" \
  -H "Content-Type: application/json" \
  -d '{"isActive": false}' | jq .message
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 20. AUDIT LOG — VERIFY NEW ACTIONS RECORDED"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE_FILE" "$BASE/admin/audit-logs?pageSize=10" \
  | jq '.data[:5] | .[].action'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " ✅ RANK CONFIG & RULES TESTS COMPLETE"
echo "═══════════════════════════════════════════════════════════════"
echo ""
echo ""
echo "═══════════════════════════════════════════════════════════════"
echo " PART 2: REFERRAL REGISTRATION + RANK PROMOTION + COMMISSION"
echo "═══════════════════════════════════════════════════════════════"
echo ""
echo "Prerequisites:"
echo "  - OTP_LOG_PLAINTEXT=1 in .env (OTP printed in backend logs)"
echo "  - A seller user with a shop approved and products"
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 21. GET REFERRER'S REFERRAL CODE"
echo "───────────────────────────────────────────────────────────────"
REFERRAL_CODE="SELLER-SEED01"
echo "Using known referral code: $REFERRAL_CODE"
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 22. REGISTER NEW USER WITH REFERRAL CODE"
echo "───────────────────────────────────────────────────────────────"
TIMESTAMP=$(date +%s)
NEW_EMAIL="testref${TIMESTAMP}@example.com"
echo "Registering: $NEW_EMAIL with referrerCode: $REFERRAL_CODE"
curl -s -X POST "$BASE/auth/register" \
  -H "Content-Type: application/json" \
  -d "{
    \"email\": \"$NEW_EMAIL\",
    \"password\": \"Test123456!\",
    \"fullName\": \"Test Referral User\",
    \"referrerCode\": \"$REFERRAL_CODE\"
  }" | jq .
echo ""
echo "⚠️  Check backend logs for OTP (OTP_LOG_PLAINTEXT=1)"
echo "    Then verify with:"
echo ""
echo "    curl -X POST $BASE/auth/register/verify-otp \\"
echo "      -H 'Content-Type: application/json' \\"
echo "      -d '{\"email\":\"$NEW_EMAIL\",\"otp\":\"<OTP_FROM_LOGS>\"}'"
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 23. VERIFY OTP (manual step — paste OTP from logs)"
echo "───────────────────────────────────────────────────────────────"
echo "After verifying OTP, the new user is linked to referrer."
echo ""
echo "To verify referral link was established:"
echo "  # Login as admin"
echo "  curl -s -c $COOKIE_FILE -X POST $BASE/auth/login \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"email\":\"admin@example.com\",\"password\":\"Admin123!\"}'"
echo ""
echo "  # Check network tree of the referrer"
echo "  curl -s -b $COOKIE_FILE '$BASE/admin/mlm/network-tree?userId=<SELLER_ID>&maxDepth=3' | jq '.data.nodes | length'"
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 24. RANK PROMOTION TEST"
echo "───────────────────────────────────────────────────────────────"
echo "To test auto-promotion (Seller→NPP rank 0→1):"
echo "  1. Referrer must be SELLER role (have approved shop)"
echo "  2. Need 2 direct F1 referrals who each have a DELIVERED order"
echo ""
echo "Manual test steps:"
echo "  a) Register 2 users with the referrer's code"
echo "  b) Each new user places an order → admin marks DELIVERED"
echo "  c) System auto-promotes referrer to rank 1"
echo ""
echo "  # Check referrer's current rank"
echo "  curl -s -b $COOKIE_FILE '$BASE/mlm/rank-progress' | jq '{mlmRank, rankName, nextRank, currentCount, requiredCount}'"
echo ""
echo "  # Force reconcile to trigger promotion check"
echo "  curl -s -b $COOKIE_FILE -X POST '$BASE/admin/mlm/ranks/reconcile' \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"userId\":\"<SELLER_USER_ID>\"}' | jq ."
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 25. REFERRAL COMMISSION TEST"
echo "───────────────────────────────────────────────────────────────"
echo "Referral commission triggers on ORDER_DELIVERED event:"
echo "  1. F1 places order (subtotal >= REFERRAL_MIN = 100 TWD)"
echo "  2. Admin updates order to DELIVERED"
echo "  3. System credits referrer's wallet with:"
echo "     commission = orderSubtotal × referralRate(referrerRank)"
echo ""
echo "  Example (rank 1, 5% referral):"
echo "    Order subtotal: 1000 TWD"
echo "    Commission: 1000 × 0.05 = 50 TWD"
echo ""
echo "  # Create order as the new user (login as new user first)"
echo "  # Then as admin, update status to DELIVERED:"
echo "  curl -s -b $COOKIE_FILE -X PATCH '$BASE/admin/orders/<ORDER_ID>/status' \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"status\":\"DELIVERED\"}' | jq ."
echo ""
echo "  # Check referrer's wallet balance after delivery"
echo "  # Login as referrer:"
echo "  curl -s -b $COOKIE_FILE '$BASE/wallet' | jq '{availableBalance, frozenBalance}'"
echo ""
echo "  # Check commission ledger"
echo "  curl -s -b $COOKIE_FILE '$BASE/wallet/transactions?page=1&pageSize=5' | jq '.data[0]'"
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 26. TEAM COMMISSION (Monthly) TEST"
echo "───────────────────────────────────────────────────────────────"
echo "Team commission uses differential (ăn chênh lệch) from DB rates."
echo "  - Rank 3: teamPercent=2%, Rank 5: teamPercent=6%"
echo "  - If upline=rank5, downline=rank3, GMV=10000:"
echo "    upline gets: 10000 × (6%-2%) = 400 TWD"
echo ""
echo "  # Run monthly settlement (as admin)"
echo "  curl -s -b $COOKIE_FILE -X POST '$BASE/admin/mlm/commissions/run-monthly' \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"yearMonth\":\"2026-08\"}' | jq ."
echo ""
echo "  # View commission report"
echo "  curl -s -b $COOKIE_FILE '$BASE/admin/mlm/commissions/report?yearMonth=2026-08' | jq '.data.summary'"
echo ""

echo "───────────────────────────────────────────────────────────────"
echo " 27. VERIFY NEW RANK RATES USED IN COMMISSION"
echo "───────────────────────────────────────────────────────────────"
echo "After adding rank 11 (teamPercent=14%):"
echo "  - Set a user to rank 11"
echo "  - Their team commission differential is 14% - downline%"
echo "  - Run monthly → check they get correct amount"
echo ""
echo "  # Set user to rank 11"
echo "  curl -s -b $COOKIE_FILE -X PATCH '$BASE/admin/mlm/users/<USER_ID>/rank' \\"
echo "    -H 'Content-Type: application/json' -d '{\"rank\":11}' | jq ."
echo ""
echo "  # Re-run monthly (idempotent key prevents double-pay)"
echo "  curl -s -b $COOKIE_FILE -X POST '$BASE/admin/mlm/commissions/run-monthly' \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"yearMonth\":\"2026-08\"}' | jq ."
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " ✅ FULL TEST SCRIPT COMPLETE"
echo "═══════════════════════════════════════════════════════════════"
echo ""
echo "Summary of verifiable behaviors:"
echo "  ✓ CRUD rank configs (create rank 11, update, disable/enable)"
echo "  ✓ CRUD promotion rules (create, update count, delete)"
echo "  ✓ Dynamic rank ceiling (reconcile uses DB max rank)"
echo "  ✓ Disabled rank blocks user assignment"
echo "  ✓ Referral code registration links new user to referrer"
echo "  ✓ Auto-promotion triggers when F1 conditions met"
echo "  ✓ Referral commission credits on DELIVERED order"
echo "  ✓ Team commission uses DB rates (not hardcoded)"
echo "  ✓ New rank 11 rates picked up by commission engine"
echo "  ✓ All actions audited"

# Cleanup
rm -f "$COOKIE_FILE"
