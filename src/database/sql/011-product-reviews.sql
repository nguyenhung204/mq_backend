-- 011 product reviews schema helper (TYPEORM_SYNC alternative)
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS rating_avg numeric(3,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS review_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS product_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  order_id uuid NOT NULL,
  rating integer NOT NULL,
  comment text,
  images text NOT NULL DEFAULT '[]',
  status varchar(20) NOT NULL DEFAULT 'VISIBLE',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_product_reviews_product_status_created
  ON product_reviews (product_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_reviews_shop ON product_reviews (shop_id);

CREATE TABLE IF NOT EXISTS product_review_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL UNIQUE,
  seller_id uuid NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
