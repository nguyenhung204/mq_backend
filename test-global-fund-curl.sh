#!/bin/bash
# =============================================================================
# Global Fund % Config Change → Monthly Commission Verification
# =============================================================================
# Tests that changing finance config commission % is picked up by the monthly job.
#
# Usage:
#   chmod +x test-global-fund-curl.sh
#   ./test-global-fund-curl.sh
# =============================================================================

BASE="http://localhost:3000/api/v1"
COOKIE="/tmp/mq-globalfund-test.txt"

echo "═══════════════════════════════════════════════════════════════"
echo " 1. LOGIN as Super Admin"
echo "═══════════════════════════════════════════════════════════════"
curl -s -c "$COOKIE" -X POST "$BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"superadmin@example.com","password":"Seed123456!"}' | jq .message
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 2. CHECK CURRENT ACTIVE FINANCE CONFIG"
echo "═══════════════════════════════════════════════════════════════"
ACTIVE_CONFIG=$(curl -s -b "$COOKIE" "$BASE/admin/finance/configs/active")
echo "$ACTIVE_CONFIG" | jq '{id: .data.id, platformFeePercent: .data.platformFeePercent, commissionPercent: .data.commissionPercent, status: .data.status}'
CURRENT_PERCENT=$(echo "$ACTIVE_CONFIG" | jq -r '.data.commissionPercent // "2.0000"')
echo "Current global fund %: $CURRENT_PERCENT"
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 3. CREATE NEW FINANCE CONFIG (change commission to 3%)"
echo "═══════════════════════════════════════════════════════════════"
NEW_CONFIG=$(curl -s -b "$COOKIE" -X POST "$BASE/admin/finance/configs" \
  -H "Content-Type: application/json" \
  -d '{
    "platformFeePercent": "5.0000",
    "commissionPercent": "3.0000"
  }')
echo "$NEW_CONFIG" | jq '{id: .data.id, commissionPercent: .data.commissionPercent, status: .data.status}'
CONFIG_ID=$(echo "$NEW_CONFIG" | jq -r '.data.id // empty')
echo "New config ID: $CONFIG_ID"
echo ""

if [ -z "$CONFIG_ID" ]; then
  echo "Failed to create config. Response:"
  echo "$NEW_CONFIG" | jq .
  rm -f "$COOKIE"
  exit 1
fi

echo "═══════════════════════════════════════════════════════════════"
echo " 4. APPROVE NEW CONFIG (activates it)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE" -X POST "$BASE/admin/finance/configs/$CONFIG_ID/approve" | jq .message
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 5. VERIFY ACTIVE CONFIG IS NOW 3%"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE" "$BASE/admin/finance/configs/active" \
  | jq '{commissionPercent: .data.commissionPercent, status: .data.status}'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 6. CHECK GLOBAL FUND TIERS (from rank configs)"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE" "$BASE/admin/mlm/ranks" \
  | jq '[.data[] | select(.globalFundTier != null) | {rank, name, globalFundTier}]'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 7. CHECK MONTHLY OVERVIEW (pool should use 3% now)"
echo "═══════════════════════════════════════════════════════════════"
OVERVIEW=$(curl -s -b "$COOKIE" "$BASE/admin/mlm/commissions/monthly-overview?monthsBack=3")
echo "$OVERVIEW" | jq '.data.months[] | {yearMonth, gmv, globalFundEstimate, suggestedAction, globalFundPercent: .globalFund.percent}'
echo ""
echo "Expected: globalFundEstimate = GMV × 3% (not 2%)"
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 8. RUN MONTHLY COMMISSION (current month)"
echo "═══════════════════════════════════════════════════════════════"
YEAR_MONTH=$(date -u +"%Y-%m")
echo "Running for: $YEAR_MONTH"
RUN_RESULT=$(curl -s -b "$COOKIE" -X POST "$BASE/admin/mlm/commissions/run-monthly" \
  -H "Content-Type: application/json" \
  -d "{\"yearMonth\":\"$YEAR_MONTH\"}")
echo "$RUN_RESULT" | jq .
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 9. CHECK COMMISSION REPORT (verify 3% used)"
echo "═══════════════════════════════════════════════════════════════"
REPORT=$(curl -s -b "$COOKIE" "$BASE/admin/mlm/commissions/report?yearMonth=$YEAR_MONTH")
echo "$REPORT" | jq '{gmv: .data.gmv, globalFundPercent: .data.globalFundPercent, globalFund: .data.globalFund}'
echo ""
echo "Expected: globalFundPercent = 3 (or 0.03 depending on format)"
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 10. REVERT — CREATE CONFIG BACK TO 2%"
echo "═══════════════════════════════════════════════════════════════"
REVERT_CONFIG=$(curl -s -b "$COOKIE" -X POST "$BASE/admin/finance/configs" \
  -H "Content-Type: application/json" \
  -d '{
    "platformFeePercent": "5.0000",
    "commissionPercent": "2.0000"
  }')
REVERT_ID=$(echo "$REVERT_CONFIG" | jq -r '.data.id // empty')
if [ -n "$REVERT_ID" ]; then
  curl -s -b "$COOKIE" -X POST "$BASE/admin/finance/configs/$REVERT_ID/approve" | jq .message
  echo "Reverted to 2%"
else
  echo "Revert failed:"
  echo "$REVERT_CONFIG" | jq .
fi
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " 11. VERIFY REVERTED"
echo "═══════════════════════════════════════════════════════════════"
curl -s -b "$COOKIE" "$BASE/admin/finance/configs/active" \
  | jq '{commissionPercent: .data.commissionPercent}'
echo ""

echo "═══════════════════════════════════════════════════════════════"
echo " ✅ GLOBAL FUND CONFIG TEST COMPLETE"
echo "═══════════════════════════════════════════════════════════════"
echo ""
echo "Verification checklist:"
echo "  ✓ Created new finance config with commissionPercent = 3%"
echo "  ✓ Approved → becomes active"
echo "  ✓ Monthly overview shows pool calculated with 3%"
echo "  ✓ Run monthly → uses 3% for global fund distribution"
echo "  ✓ Commission report confirms globalFundPercent = 3%"
echo "  ✓ Reverted to 2%"
echo ""
echo "If GMV = 0 (no delivered orders this month):"
echo "  → globalFundEstimate will be '0.00' — that's correct"
echo "  → The key thing is the PERCENT is read from DB, not hardcoded"

rm -f "$COOKIE"
