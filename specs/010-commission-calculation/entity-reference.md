# Commission (010) — Entity Reference

Branch: `feat/012-commission-calculation` (depends on 011)

## Four pillars

1. **TEAM** — differential monthly via closure downline PV (ex-self)
2. **REFERRAL** — chỉ **đơn gia nhập** (đơn đầu tiên được tính doanh số) có `subtotal >= 2000` **TWD**, trả khi đơn đủ điều kiện doanh số (đã trả tiền, đã giao, hết 7 ngày đổi trả) → upline trực tiếp có role `SELLER`, % theo cấp (trần 10%). Mua lại = 0. **Not** gated by `isEnrollmentPackage`.
3. **GLOBAL** — mỗi quỹ 2% GMV theo cấp 5–10, trả theo **quý**; stack; quỹ không ai đủ điều kiện → công ty giữ. Mỗi người nhận floor(quỹ / số người), quỹ cắt đến xu. Đơn hoàn (toàn phần hoặc một phần): tính lại quỹ trên GMV ròng rồi chia đều lại, thu hồi phần chênh, nên người cùng quỹ luôn giữ bằng nhau (BUG-020)
4. **LOYALTY** (全勤獎) — **tắt mặc định** (setting `loyaltyBonusEnabled`); khi bật: 12 tháng liên tiếp, tháng nào cũng có ít nhất một đơn `subtotal >= 2000` TWD (còn lại sau hoàn tiền) → +28000 TWD

`isEnrollmentPackage` on variants is **optional catalog metadata only** — unused by commission engines.
## Entities

### `mlm_rank_configs`
rank, name, teamPercent, referralPercent, globalFundTier?

### `commission_ledger`
type REFERRAL|TEAM|GLOBAL|LOYALTY · beneficiary · amounts · idempotencyKey · status

### `monthly_volume_snapshots` (optional)
userId + yearMonth · personalPv · downlinePv
