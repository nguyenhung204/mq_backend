import 'dotenv/config';
import { DataSource, In } from 'typeorm';
import { ProductStatus } from '../common/constants/product-status';
import { ShopStatus } from '../common/constants/shop-status';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import { User } from '../modules/users/entities/user.entity';
import { Shop } from '../modules/shops/entities/shop.entity';
import { Category } from '../modules/products/entities/category.entity';
import { Product } from '../modules/products/entities/product.entity';
import { Variant } from '../modules/inventory/entities/variant.entity';
import { Warehouse } from '../modules/inventory/entities/warehouse.entity';
import { WarehouseInventory } from '../modules/inventory/entities/warehouse-inventory.entity';

const PLACEHOLDER_IMG = (id: number) => `/images/products/${String(id).padStart(2, '0')}.jpg`;

export interface MockProductDef {
  sku: string;
  title: string;
  description: string;
  categorySlug: string;
  price: string;
  stock: number;
  imageIdx: number;
  countryCodes?: string[];
  options?: Record<string, string>;
  attributes?: Record<string, unknown>;
}

// ─── GLOBAL PRODUCTS (AVAILABLE ACROSS ALL 5 MARKETS) ───────────────────────────
const GLOBAL_MARKETS = ['TW', 'VN', 'US', 'SG', 'MY'];

export const GLOBAL_MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-001',
    title: 'MQ Heritage Leather Tote',
    description: 'Handcrafted full-grain leather tote with minimalist silhouette. Designed for everyday carry with reinforced handles and interior organization pockets.',
    categorySlug: 'accessories',
    price: '189.00',
    stock: 25,
    imageIdx: 1,
    countryCodes: GLOBAL_MARKETS,
    attributes: { material: 'Leather', brand: 'MQ Studio' },
  },
  {
    sku: 'MOCK-SKU-002',
    title: 'MQ Merino Crew Sweater',
    description: 'Ultra-soft merino wool crew neck in a relaxed fit. Temperature-regulating and naturally odor-resistant for year-round wear.',
    categorySlug: 'women-fashion',
    price: '128.00',
    stock: 40,
    imageIdx: 2,
    countryCodes: GLOBAL_MARKETS,
    options: { size: 'M', color: 'Navy' },
    attributes: { material: 'Merino Wool', brand: 'MQ Apparel' },
  },
  {
    sku: 'MOCK-SKU-003',
    title: 'MQ Ceramic Pour Over Set',
    description: 'Artisanal ceramic dripper with heat-resistant borosilicate glass carafe. Engineered for balanced extraction and clean coffee profiles.',
    categorySlug: 'kitchen',
    price: '64.00',
    stock: 30,
    imageIdx: 3,
    countryCodes: GLOBAL_MARKETS,
    attributes: { material: 'Ceramic & Glass', brand: 'MQ Home' },
  },
  {
    sku: 'MOCK-SKU-004',
    title: 'MQ Minimalist Mechanical Watch',
    description: 'Automatic mechanical timepiece with sapphire crystal face and brushed stainless steel casing. 40-hour power reserve with exhibition caseback.',
    categorySlug: 'accessories',
    price: '345.00',
    stock: 15,
    imageIdx: 4,
    countryCodes: GLOBAL_MARKETS,
    attributes: { movement: 'Automatic', caseSize: '39mm' },
  },
  {
    sku: 'MOCK-SKU-005',
    title: 'MQ Linen Relaxed Trousers',
    description: 'Breathable 100% French linen trousers featuring an elasticated drawstring waistband and tapered ankle crop for effortless warm-weather tailoring.',
    categorySlug: 'men-fashion',
    price: '115.00',
    stock: 35,
    imageIdx: 5,
    countryCodes: GLOBAL_MARKETS,
    options: { size: '32', color: 'Sand' },
    attributes: { material: '100% French Linen' },
  },
  {
    sku: 'MOCK-SKU-006',
    title: 'MQ Studio Bluetooth Speaker',
    description: 'Acoustically tuned portable speaker with walnut veneer grille. Delivers 360-degree sound with 16-hour continuous playtime.',
    categorySlug: 'audio',
    price: '175.00',
    stock: 20,
    imageIdx: 6,
    countryCodes: GLOBAL_MARKETS,
    attributes: { connectivity: 'Bluetooth 5.2', battery: '16h' },
  },
  {
    sku: 'MOCK-SKU-007',
    title: 'MQ Structured Wool Blazer',
    description: 'Tailored single-breasted blazer in virgin Italian wool. Fully lined with internal chest pockets and horn buttons.',
    categorySlug: 'women-fashion',
    price: '280.00',
    stock: 18,
    imageIdx: 7,
    countryCodes: GLOBAL_MARKETS,
    options: { size: 'S', color: 'Charcoal' },
    attributes: { material: 'Virgin Wool' },
  },
  {
    sku: 'MOCK-SKU-008',
    title: 'MQ Matte Ceramic Vase',
    description: 'Sculptural organic ceramic vase with textured matte glaze. Beautiful as a standalone centerpiece or for dried botanical stems.',
    categorySlug: 'lighting',
    price: '58.00',
    stock: 45,
    imageIdx: 8,
    countryCodes: GLOBAL_MARKETS,
    attributes: { height: '24cm', finish: 'Matte' },
  },
  {
    sku: 'MOCK-SKU-009',
    title: 'MQ Everyday Canvas Sneaker',
    description: 'Low-profile vulcanized sneakers with heavy organic cotton canvas upper and natural gum rubber sole. Molded cork insole for all-day cushioning.',
    categorySlug: 'footwear',
    price: '98.00',
    stock: 50,
    imageIdx: 9,
    countryCodes: GLOBAL_MARKETS,
    options: { size: '42', color: 'Off-White' },
    attributes: { upper: 'Organic Canvas', sole: 'Natural Rubber' },
  },
  {
    sku: 'MOCK-SKU-010',
    title: 'MQ Precision Wireless Mouse',
    description: 'Ergonomic multi-device mouse with silent magnetic scroll wheel and optical tracking on any surface, including glass. Dual Bluetooth + 2.4GHz.',
    categorySlug: 'computers-peripherals',
    price: '89.00',
    stock: 60,
    imageIdx: 10,
    countryCodes: GLOBAL_MARKETS,
    attributes: { dpi: 4000, sensor: 'Darkfield' },
  },
  {
    sku: 'MOCK-SKU-011',
    title: 'MQ Brass Dimmable Desk Lamp',
    description: 'Adjustable solid brass task lamp with integrated warm LED emitter (2700K). Touch-sensitive step-less dimming base for focused illumination.',
    categorySlug: 'lighting',
    price: '134.00',
    stock: 22,
    imageIdx: 11,
    countryCodes: GLOBAL_MARKETS,
    attributes: { power: '9W LED', colorTemp: '2700K' },
  },
  {
    sku: 'MOCK-SKU-012',
    title: 'MQ Mulberry Silk Twill Scarf',
    description: 'Hand-rolled silk scarf featuring timeless geometric motifs. Luxuriously soft handfeel and natural luster suitable for year-round styling.',
    categorySlug: 'accessories',
    price: '88.00',
    stock: 35,
    imageIdx: 12,
    countryCodes: GLOBAL_MARKETS,
    attributes: { dimensions: '90x90cm', material: '100% Silk' },
  },
  {
    sku: 'MOCK-SKU-013',
    title: 'MQ Wireless ANC Headphones',
    description: 'Flagship over-ear headphones with hybrid active noise cancellation and 40mm bio-cellulose dynamic drivers. 30-hour battery life with USB-C quick charge.',
    categorySlug: 'audio',
    price: '320.00',
    stock: 35,
    imageIdx: 13,
    countryCodes: GLOBAL_MARKETS,
    attributes: { anc: true, battery: '30h', codec: 'LDAC/AAC' },
  },
  {
    sku: 'MOCK-SKU-014',
    title: 'MQ Minimalist Everyday Backpack',
    description: 'Water-resistant 900D recycled nylon pack with dedicated 16-inch laptop compartment, quick-access passport pocket, and luggage pass-through.',
    categorySlug: 'accessories',
    price: '165.00',
    stock: 28,
    imageIdx: 14,
    countryCodes: GLOBAL_MARKETS,
    attributes: { capacity: '20L', laptop: '16 inch' },
  },
  {
    sku: 'MOCK-SKU-015',
    title: 'MQ Botanical Hydrating Facial Cream',
    description: 'Intense barrier-restoring moisture cream enriched with botanical squalane and 5-ceramide complex. Dermatologically tested for sensitive skin.',
    categorySlug: 'skincare',
    price: '95.00',
    stock: 50,
    imageIdx: 15,
    countryCodes: GLOBAL_MARKETS,
    attributes: { volume: '50ml', skinType: 'All skin types' },
  },
  {
    sku: 'MOCK-SKU-016',
    title: 'MQ Pro Cushion Alignment Yoga Mat',
    description: '6mm high-density eco-friendly natural tree rubber yoga mat with laser-engraved alignment guides and non-slip polyurethane grip.',
    categorySlug: 'fitness',
    price: '78.00',
    stock: 40,
    imageIdx: 16,
    countryCodes: GLOBAL_MARKETS,
    attributes: { thickness: '6mm', material: 'Tree Rubber & PU' },
  },
  {
    sku: 'MOCK-SKU-017',
    title: 'MQ Magnetic Wireless Power Bank 10000mAh',
    description: 'Ultra-slim magnetic fast-charging battery pack with LED battery gauge and bi-directional 20W USB-C Power Delivery.',
    categorySlug: 'phones-accessories',
    price: '75.00',
    stock: 45,
    imageIdx: 17,
    countryCodes: GLOBAL_MARKETS,
    attributes: { capacity: '10000mAh', output: '20W PD' },
  },
  {
    sku: 'MOCK-SKU-018',
    title: 'MQ Braided Magnetic Fast Cable (2M)',
    description: 'Reinforced aramid-fiber braided USB-C to USB-C cable supporting 100W PD charging with silicone cable tie.',
    categorySlug: 'phones-accessories',
    price: '28.00',
    stock: 90,
    imageIdx: 18,
    countryCodes: GLOBAL_MARKETS,
    attributes: { length: '2m', wattage: '100W' },
  },
  {
    sku: 'MOCK-SKU-019',
    title: 'MQ 65W GaN Dual-Port Travel Charger',
    description: 'Compact pocket charger utilizing Gallium Nitride semiconductors for cooler, high-speed charging of laptops and smartphones simultaneously.',
    categorySlug: 'phones-accessories',
    price: '49.00',
    stock: 65,
    imageIdx: 19,
    countryCodes: GLOBAL_MARKETS,
    attributes: { ports: '2x USB-C', tech: 'GaN III' },
  },
  {
    sku: 'MOCK-SKU-020',
    title: 'MQ Aircraft Aluminum Laptop Stand',
    description: 'Ergonomic foldable desktop riser engineered with sandblasted anodized aluminum. Optimizes viewing posture and passive heat dissipation.',
    categorySlug: 'computers-peripherals',
    price: '55.00',
    stock: 55,
    imageIdx: 20,
    countryCodes: GLOBAL_MARKETS,
    attributes: { material: 'Anodized Aluminum', compatibility: '10-17 inch' },
  },
  {
    sku: 'MOCK-SKU-021',
    title: 'MQ Compact Mechanical Keyboard (Gateron Red)',
    description: '75% layout hot-swappable mechanical keyboard featuring sound-dampening silicone gaskets, RGB backlight, and PBT dye-sub keycaps.',
    categorySlug: 'computers-peripherals',
    price: '139.00',
    stock: 30,
    imageIdx: 21,
    countryCodes: GLOBAL_MARKETS,
    options: { switch: 'Red Linear', layout: '75%' },
    attributes: { connection: 'Tri-Mode', keycaps: 'PBT' },
  },
  {
    sku: 'MOCK-SKU-022',
    title: 'MQ 4K IPS Ultra-Thin Portable Monitor 15.6"',
    description: 'Lightweight secondary display with 100% sRGB color coverage, dual USB-C full-function ports, mini-HDMI, and magnetic folio stand cover.',
    categorySlug: 'computers-peripherals',
    price: '269.00',
    stock: 18,
    imageIdx: 22,
    countryCodes: GLOBAL_MARKETS,
    attributes: { resolution: '4K UHD', panel: 'IPS' },
  },
  {
    sku: 'MOCK-SKU-023',
    title: 'MQ Hi-Res Studio True Wireless Earbuds',
    description: 'Audiophile-tuned earbuds with Knowles balanced armatures and dual active noise cancellation microphones. Wireless charging Qi-certified case.',
    categorySlug: 'audio',
    price: '149.00',
    stock: 40,
    imageIdx: 23,
    countryCodes: GLOBAL_MARKETS,
    attributes: { anc: true, batteryTotal: '32h' },
  },
  {
    sku: 'MOCK-SKU-024',
    title: 'MQ Heavyweight Organic Cotton Tee',
    description: '280 GSM combed organic cotton t-shirt with durable ribbed collar and structured boxy drape. Pre-shrunk for consistent fit.',
    categorySlug: 'men-fashion',
    price: '42.00',
    stock: 80,
    imageIdx: 24,
    countryCodes: GLOBAL_MARKETS,
    options: { size: 'L', color: 'White' },
    attributes: { gsm: 280, material: '100% Organic Cotton' },
  },
  {
    sku: 'MOCK-SKU-025',
    title: 'MQ Waterproof All-Weather Trench Coat',
    description: 'Classic double-breasted silhouette constructed from breathable waterproof bonded twill. Removable storm collar and tortoiseshell buckle belt.',
    categorySlug: 'women-fashion',
    price: '340.00',
    stock: 14,
    imageIdx: 25,
    countryCodes: GLOBAL_MARKETS,
    options: { size: 'M', color: 'Beige' },
    attributes: { waterproof: '10000mm' },
  },
  {
    sku: 'MOCK-SKU-026',
    title: 'MQ Chelsea Calfskin Boots',
    description: 'Timeless pull-on boots crafted with burnished Italian calf leather and durable Goodyear welted Dainite studded rubber soles.',
    categorySlug: 'footwear',
    price: '245.00',
    stock: 22,
    imageIdx: 26,
    countryCodes: GLOBAL_MARKETS,
    options: { size: '43', color: 'Dark Brown' },
    attributes: { construction: 'Goodyear Welt' },
  },
  {
    sku: 'MOCK-SKU-027',
    title: 'MQ Walnut Wood Ergonomic Lounge Chair',
    description: 'Mid-century Scandinavian-inspired lounge chair sculpted from solid American walnut and upholstered in premium top-grain cognac leather.',
    categorySlug: 'furniture',
    price: '890.00',
    stock: 8,
    imageIdx: 27,
    countryCodes: GLOBAL_MARKETS,
    attributes: { wood: 'American Walnut', leather: 'Top-Grain' },
  },
  {
    sku: 'MOCK-SKU-028',
    title: 'MQ Modular Floating Wall Shelf Set',
    description: 'Pack of three concealed-mount floating shelves finished in natural oak veneer. Holds up to 15kg per tier for books and collectibles.',
    categorySlug: 'furniture',
    price: '86.00',
    stock: 35,
    imageIdx: 28,
    countryCodes: GLOBAL_MARKETS,
    attributes: { material: 'Oak Veneer', count: '3-piece' },
  },
  {
    sku: 'MOCK-SKU-029',
    title: 'MQ Triple-Ply Stainless Steel Sauté Pan 28cm',
    description: 'Commercial-grade clad cookware with aluminum core for even heat distribution across induction, gas, and electric cooktops. Oven safe to 260°C.',
    categorySlug: 'kitchen',
    price: '110.00',
    stock: 28,
    imageIdx: 29,
    countryCodes: GLOBAL_MARKETS,
    attributes: { diameter: '28cm', material: '3-Ply Stainless' },
  },
  {
    sku: 'MOCK-SKU-030',
    title: 'MQ Damascus Steel Chef Knife 8"',
    description: '67-layer Japanese VG-10 core Damascus steel chef knife with ergonomic octagonal stabilized pakkawood handle. Hand-sharpened 15-degree edge.',
    categorySlug: 'kitchen',
    price: '145.00',
    stock: 24,
    imageIdx: 30,
    countryCodes: GLOBAL_MARKETS,
    attributes: { steel: 'VG-10 67-Layer', hardness: '60±2 HRC' },
  },
  {
    sku: 'MOCK-SKU-031',
    title: 'MQ Purifying BHA + Tea Tree Cleanser 150ml',
    description: 'pH-balanced foaming gel facial cleanser formulated with salicylic acid and tea tree leaf extract to gently unclog pores without stripping moisture.',
    categorySlug: 'skincare',
    price: '34.00',
    stock: 65,
    imageIdx: 31,
    countryCodes: GLOBAL_MARKETS,
    attributes: { volume: '150ml', ph: '5.5' },
  },
  {
    sku: 'MOCK-SKU-032',
    title: 'MQ Velvet Matte Long-Wear Lipstick',
    description: 'Non-drying velvet matte formulation enriched with camellia oil and vitamin E for comfortable 12-hour pigmented wear.',
    categorySlug: 'makeup',
    price: '32.00',
    stock: 75,
    imageIdx: 32,
    countryCodes: GLOBAL_MARKETS,
    options: { shade: 'Rosy Nude' },
    attributes: { finish: 'Velvet Matte' },
  },
  {
    sku: 'MOCK-SKU-033',
    title: 'MQ Modular Wooden Architecture Block Set',
    description: '80-piece precision-milled untreated beechwood block system inspired by Bauhaus architecture. Promotes open-ended tactile spatial building.',
    categorySlug: 'building-toys',
    price: '68.00',
    stock: 40,
    imageIdx: 33,
    countryCodes: GLOBAL_MARKETS,
    attributes: { material: 'Solid Beechwood', count: '80 pcs' },
  },
  {
    sku: 'MOCK-SKU-034',
    title: 'MQ Aerodynamic Carbon Kite & Winder',
    description: 'Ripstop nylon dual-line sport kite with carbon composite frame. Designed for smooth handling and agile maneuvers in light-to-moderate winds.',
    categorySlug: 'outdoor-toys',
    price: '46.00',
    stock: 35,
    imageIdx: 34,
    countryCodes: GLOBAL_MARKETS,
    attributes: { wingspan: '140cm', frame: 'Carbon' },
  },
  {
    sku: 'MOCK-SKU-035',
    title: 'MQ Modern Architecture & Design Anthology',
    description: 'Comprehensive monograph exploring contemporary spatial design, typography, and sustainable architectural case studies.',
    categorySlug: 'education-books',
    price: '48.00',
    stock: 40,
    imageIdx: 35,
    countryCodes: GLOBAL_MARKETS,
    attributes: { format: 'Hardcover', pages: 320, fullColor: true },
  },
  {
    sku: 'MOCK-SKU-036',
    title: 'MQ Single-Origin Ethiopian Coffee Beans',
    description: 'Whole bean specialty Arabica coffee from Yirgacheffe. Medium light roast offering bright floral jasmine and bergamot citrus notes.',
    categorySlug: 'beverages',
    price: '28.00',
    stock: 70,
    imageIdx: 36,
    countryCodes: GLOBAL_MARKETS,
    attributes: { origin: 'Yirgacheffe, Ethiopia', roast: 'Medium-Light', weight: '250g' },
  },
  {
    sku: 'MOCK-SKU-037',
    title: 'MQ Truffle Sea Salt Artisan Chips 150g',
    description: 'Kettle-cooked golden potato chips seasoned with black summer truffles and hand-harvested Atlantic sea salt.',
    categorySlug: 'snacks',
    price: '16.00',
    stock: 90,
    imageIdx: 3,
    countryCodes: GLOBAL_MARKETS,
    attributes: { weight: '150g', flavor: 'Black Truffle & Sea Salt' },
  },
];

// ─── TAIWAN MARKET SPECIFIC PRODUCTS (TW) ───────────────────────────────────────
export const TAIWAN_MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-TW-001',
    title: '阿里山特選高山烏龍茶 150g 精裝罐',
    description: '採摘自海拔1400公尺阿里山高山茶區，手工採摘一心二葉。茶湯蜜綠帶金黃，香氣清雅高長，帶有獨特高山冷冽清香與甘醇喉韻。',
    categorySlug: 'beverages',
    price: '480.00',
    stock: 60,
    imageIdx: 36,
    countryCodes: ['TW'],
    attributes: { origin: '嘉義阿里山', roast: '輕焙火', weight: '150g' },
  },
  {
    sku: 'MOCK-SKU-TW-002',
    title: '微熱山丘經典土鳳梨酥 10入禮盒',
    description: '嚴選台灣在地土產鳳梨熬製微酸濃郁內餡，搭配天然奶油與日本麵粉烤製香酥外皮，無人工添加物，送禮自用首選。',
    categorySlug: 'snacks',
    price: '420.00',
    stock: 80,
    imageIdx: 3,
    countryCodes: ['TW'],
    attributes: { shelfLife: '45天', origin: '南投市', weight: '500g' },
  },
  {
    sku: 'MOCK-SKU-TW-003',
    title: '華碩 ROG Gladius III 三模無線電競滑鼠',
    description: '搭載光學感應器最高達 26,000 DPI，獨家微動開關插槽設計，支援 2.4GHz、藍牙 BLE 與有線 Type-C 三模連線。',
    categorySlug: 'computers-peripherals',
    price: '2890.00',
    stock: 25,
    imageIdx: 10,
    countryCodes: ['TW'],
    attributes: { dpi: 26000, sensor: 'AimPoint', rgb: true },
  },
  {
    sku: 'MOCK-SKU-TW-004',
    title: '捷安特 碳纖維超輕量公路車水壺架',
    description: '採用高模數碳纖維單體成型技術，極致輕量僅 21g，流線曲面設計牢固鎖定水壺，專為競速公路車與長途耐力騎乘設計。',
    categorySlug: 'fitness',
    price: '950.00',
    stock: 35,
    imageIdx: 16,
    countryCodes: ['TW'],
    attributes: { material: 'Carbon Fiber', weight: '21g' },
  },
  {
    sku: 'MOCK-SKU-TW-005',
    title: '舊振南 經典綠豆椪 6入典藏禮盒',
    description: '百年老店傳承古法製作，李白綠豆椪細緻綿密綠豆沙餡，皮薄層次分明，入口即化，香醇不膩。',
    categorySlug: 'snacks',
    price: '360.00',
    stock: 45,
    imageIdx: 34,
    countryCodes: ['TW'],
    attributes: { brand: '舊振南', shelfLife: '30天' },
  },
  {
    sku: 'MOCK-SKU-TW-006',
    title: '欣蘭 DMC 黑裡透白深層清潔凍膜 500g',
    description: '台灣美容護膚經典聖品，天然孟宗竹炭微粒深入毛孔吸附粉刺與多餘皮脂，金縷梅與小黃瓜精華深層舒緩保濕。',
    categorySlug: 'skincare',
    price: '590.00',
    stock: 50,
    imageIdx: 15,
    countryCodes: ['TW'],
    attributes: { volume: '500g', effect: '深層毛孔清潔' },
  },
  {
    sku: 'MOCK-SKU-TW-007',
    title: '大同 10人份全不鏽鋼經典電鍋 (TAC-10L-NJ)',
    description: '台灣家庭必備國民廚電，鍋身、外鍋、內鍋皆採用食品級SUS 304不銹鋼，蒸煮燉滷皆宜，雙重安全溫控設計。',
    categorySlug: 'kitchen',
    price: '3450.00',
    stock: 18,
    imageIdx: 28,
    countryCodes: ['TW'],
    attributes: { capacity: '10人份', material: 'SUS 304 不銹鋼' },
  },
  {
    sku: 'MOCK-SKU-TW-008',
    title: '台灣檜木精油純露室內芳香擴香組',
    description: '萃取自台灣特有阿里山台灣檜木蒸餾純精油，散發沉穩溫暖的天然木質香氣，具天然防蟲舒眠清新功效。',
    categorySlug: 'home-living',
    price: '1280.00',
    stock: 20,
    imageIdx: 8,
    countryCodes: ['TW'],
    attributes: { volume: '100ml', origin: '台灣阿里山' },
  },
  {
    sku: 'MOCK-SKU-TW-009',
    title: '誠品選品 簡約手工植鞣牛皮筆袋',
    description: '選用歐洲進口植鞣頭層牛皮，台灣資深皮匠全手工雙針縫線，皮質厚實隨時光呈現獨特溫潤琥珀色澤。',
    categorySlug: 'accessories',
    price: '890.00',
    stock: 40,
    imageIdx: 1,
    countryCodes: ['TW'],
    attributes: { material: '植鞣牛皮', capacity: '5-7支筆' },
  },
  {
    sku: 'MOCK-SKU-TW-010',
    title: '宏碁 Predator 27吋 2K 180Hz 電競液晶螢幕',
    description: 'Fast-IPS 面板支援 2560x1440 WQHD 解析度，高達 180Hz 更新率與 0.5ms 反應時間，相容 AMD FreeSync Premium。',
    categorySlug: 'computers-peripherals',
    price: '6990.00',
    stock: 12,
    imageIdx: 22,
    countryCodes: ['TW'],
    attributes: { size: '27 inch', refreshRate: '180Hz', panel: 'Fast IPS' },
  },
  {
    sku: 'MOCK-SKU-TW-011',
    title: '鶯歌手作 柴燒粗陶蓋碗茶具組',
    description: '台灣新北鶯歌名窯柴窯燒造，落灰自然上釉呈現質樸陶韻，包含柴燒蓋碗一只與品茗杯二只，茶湯口感圓潤。',
    categorySlug: 'kitchen',
    price: '2200.00',
    stock: 15,
    imageIdx: 3,
    countryCodes: ['TW'],
    attributes: { origin: '新北鶯歌', kiln: '柴燒窯' },
  },
  {
    sku: 'MOCK-SKU-TW-012',
    title: '森田藥粧 玻尿酸超保濕複合精華面膜 (10片盒裝)',
    description: '採用日本進口頂級玻尿酸水分子，多重微導滲透科技，深層補水撫平乾燥細紋，親膚羽絲縷面膜布服貼透氣。',
    categorySlug: 'skincare',
    price: '299.00',
    stock: 100,
    imageIdx: 15,
    countryCodes: ['TW'],
    attributes: { count: '10片', effect: '保濕彈潤' },
  },
  {
    sku: 'MOCK-SKU-TW-013',
    title: '奇美 LED 護眼立燈 觸控無段調光',
    description: '超廣角均勻照度，無藍光危害無可見頻閃，軟管燈臂可360度自由調整投光角度，智能觸控面板自由調整色溫與亮度。',
    categorySlug: 'lighting',
    price: '1880.00',
    stock: 22,
    imageIdx: 11,
    countryCodes: ['TW'],
    attributes: { power: '12W', colorTemp: '3000K-6000K' },
  },
  {
    sku: 'MOCK-SKU-TW-014',
    title: '廣富號 台南手工帆布日行隨身托特包',
    description: '台南老牌帆布工坊嚴選台灣重磅16安純棉帆布，精緻包邊加固提帶，耐磨耐重，簡約百搭文青質感。',
    categorySlug: 'accessories',
    price: '1480.00',
    stock: 30,
    imageIdx: 14,
    countryCodes: ['TW'],
    attributes: { origin: '台南市', canvas: '16 oz' },
  },
  {
    sku: 'MOCK-SKU-TW-015',
    title: '台南後壁 冠軍特等越光米 2kg 真空包裝',
    description: '烏樹林清澈好水灌溉，米粒飽滿晶瑩剔透，煮熟後米香濃郁帶彈性，冷飯依舊保持Q彈口感。',
    categorySlug: 'groceries',
    price: '320.00',
    stock: 70,
    imageIdx: 34,
    countryCodes: ['TW'],
    attributes: { origin: '台南後壁', weight: '2kg', variety: '越光米' },
  },
  {
    sku: 'MOCK-SKU-TW-016',
    title: '台灣藍染 天然純手工棉麻長版圍巾 (暫時缺貨)',
    description: '三峽傳統大菁藍染工藝，經多次浸染天然氧化而成深邃藍靛色，質地輕柔透氣，每一條紋理皆為獨一無二手工之美。',
    categorySlug: 'accessories',
    price: '1680.00',
    stock: 0,
    imageIdx: 12,
    countryCodes: ['TW'],
    attributes: { origin: '新北三峽', dye: '天然植物藍染' },
  },
];

// ─── VIETNAM MARKET SPECIFIC PRODUCTS (VN) ─────────────────────────────────────
export const VIETNAM_MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-VN-001',
    title: 'Cà Phê Robusta Hạt Đắk Lắk Rang Mộc 500g',
    description: 'Hạt cà phê Robusta tuyển chọn từ vùng đất đỏ bazan Buôn Ma Thuột Đắk Lắk. Rang mộc nguyên chất, hương thơm đậm đà, vị đắng dịu hậu vị ngọt sâu.',
    categorySlug: 'beverages',
    price: '195.00',
    stock: 80,
    imageIdx: 36,
    countryCodes: ['VN'],
    attributes: { origin: 'Buôn Ma Thuột, Đắk Lắk', roast: 'Medium-Dark', weight: '500g' },
  },
  {
    sku: 'MOCK-SKU-VN-002',
    title: 'Trà Sen Tây Hồ Thượng Hạng Ướp Hoa Tươi 100g',
    description: 'Trà sen thủ công truyền thống Hà Nội, ướp từ chè Thái Nguyên móc câu với gạo sen Bách Diệp Tây Hồ tự nhiên. Hương sen thanh khiết đượm đà vị trà.',
    categorySlug: 'beverages',
    price: '450.00',
    stock: 40,
    imageIdx: 3,
    countryCodes: ['VN'],
    attributes: { origin: 'Tây Hồ, Hà Nội', weight: '100g' },
  },
  {
    sku: 'MOCK-SKU-VN-003',
    title: 'Hạt Điều Bình Phước Rang Muối Vỏ Lụa Loại A 500g',
    description: 'Hạt điều cùi Bình Phước đều hạt, giòn rụm béo ngậy tự nhiên, rang muối củi giữ trọn hương vị truyền thống thơm ngon giàu dưỡng chất.',
    categorySlug: 'snacks',
    price: '230.00',
    stock: 90,
    imageIdx: 34,
    countryCodes: ['VN'],
    attributes: { grade: 'A cao cấp', origin: 'Bình Phước', weight: '500g' },
  },
  {
    sku: 'MOCK-SKU-VN-004',
    title: 'Balo Chống Nước Saigon Minimalist Đựng Laptop 15.6"',
    description: 'Vải dù trượt nước Oxford 1680D cao cấp, quai đeo đệm thoáng khí chống mỏi vai, ngăn chống sốc riêng cho laptop cùng nhiều ngăn phụ tiện ích.',
    categorySlug: 'accessories',
    price: '590.00',
    stock: 35,
    imageIdx: 14,
    countryCodes: ['VN'],
    attributes: { capacity: '22L', laptop: '15.6 inch', brand: 'Saigon Urban' },
  },
  {
    sku: 'MOCK-SKU-VN-005',
    title: 'Nồi Cơm Điện Cao Tần Sunhouse 1.8L Lòng Nồi Niêu',
    description: 'Công nghệ đốt nóng cảm ứng từ IH đa chiều, lòng nồi niêu hợp kim nhôm đúc phủ chống dính ceramic bền bỉ, hạt cơm chín đều dẻo thơm.',
    categorySlug: 'kitchen',
    price: '2190.00',
    stock: 20,
    imageIdx: 28,
    countryCodes: ['VN'],
    attributes: { capacity: '1.8L', tech: 'IH cao tần', brand: 'Sunhouse' },
  },
  {
    sku: 'MOCK-SKU-VN-006',
    title: 'Tinh Dầu Tràm Trà Huế Nguyên Chất Chưng Cất Thủ Công 50ml',
    description: 'Chiết xuất 100% từ lá tràm gió tự nhiên tại Lộc Thủy Phú Lộc Huế. Mùi hương ấm nồng dịu nhẹ, giữ ấm cơ thể, chống muỗi và xông phòng kháng khuẩn.',
    categorySlug: 'skincare',
    price: '180.00',
    stock: 65,
    imageIdx: 15,
    countryCodes: ['VN'],
    attributes: { origin: 'Huế', volume: '50ml', pure: '100% tự nhiên' },
  },
  {
    sku: 'MOCK-SKU-VN-007',
    title: 'Khăn Lụa Tơ Tằm Vạn Phúc Hà Đông Thêu Hoa Sen',
    description: 'Dệt từ 100% tơ tằm tự nhiên tại làng lụa nghìn năm Vạn Phúc, họa tiết hoa sen thêu tay tinh tế, chất lụa mềm mại mát mùa hè ấm mùa đông.',
    categorySlug: 'women-fashion',
    price: '680.00',
    stock: 25,
    imageIdx: 12,
    countryCodes: ['VN'],
    attributes: { material: '100% Tơ tằm', size: '180x70cm' },
  },
  {
    sku: 'MOCK-SKU-VN-008',
    title: 'Bàn Phím Cơ Không Dây DareU EK871 Bluetooth 3 Mode',
    description: 'Layout 71 phím nhỏ gọn, kết nối Bluetooth 5.0, không dây 2.4G và có dây Type-C. Switch DareU D-Switch gõ êm, pin sạc 1900mAh dùng lâu.',
    categorySlug: 'computers-peripherals',
    price: '1150.00',
    stock: 30,
    imageIdx: 10,
    countryCodes: ['VN'],
    attributes: { keys: 71, connection: 'Tri-Mode', battery: '1900mAh' },
  },
  {
    sku: 'MOCK-SKU-VN-009',
    title: 'Giày Sneaker Vải Biti\'s Hunter Street Nam Nữ Đen Trắng',
    description: 'Phiên bản Streetwear đế đệm LiteFlex cao cấp đàn hồi nhẹ êm, vải canvas dệt thoáng khí, phong cách đường phố trẻ trung năng động.',
    categorySlug: 'footwear',
    price: '890.00',
    stock: 45,
    imageIdx: 9,
    countryCodes: ['VN'],
    options: { size: '41', color: 'Black' },
    attributes: { brand: "Biti's", sole: 'LiteFlex' },
  },
  {
    sku: 'MOCK-SKU-VN-010',
    title: 'Gốm Sứ Bát Tràng Bình Hoa Dáng Giọt Nước Men Rạn Cổ',
    description: 'Tác phẩm gốm nung củi truyền thống Bát Tràng, kỹ thuật men rạn ngà độc đáo từ thế kỷ 16, tạo nét đẹp trang nhã hoài cổ cho không gian sống.',
    categorySlug: 'furniture',
    price: '490.00',
    stock: 25,
    imageIdx: 8,
    countryCodes: ['VN'],
    attributes: { height: '30cm', ceramic: 'Bát Tràng men rạn' },
  },
  {
    sku: 'MOCK-SKU-VN-011',
    title: 'Nước Mắm Cá Cơm Phú Quốc Truyền Thống 40 Độ Đạm 520ml',
    description: 'Ủ chượp ròng 12-15 tháng trong thùng gỗ bời lời tại đảo ngọc Phú Quốc từ 100% cá cơm than tươi và muối biển Bà Rịa, không chất bảo quản.',
    categorySlug: 'groceries',
    price: '160.00',
    stock: 100,
    imageIdx: 3,
    countryCodes: ['VN'],
    attributes: { nitrogen: '40N', volume: '520ml', origin: 'Phú Quốc' },
  },
  {
    sku: 'MOCK-SKU-VN-012',
    title: 'Nến Thơm Tinh Dầu Đà Lạt Pine & Amber Hũ Xi Măng 200g',
    description: 'Sáp đậu nành thiên nhiên phối tinh dầu thông rừng Đà Lạt và hổ phách ấm cúng. Hũ xi măng thủ công tối giản sang trọng, bấc gỗ nổ lách tách thư giãn.',
    categorySlug: 'lighting',
    price: '320.00',
    stock: 40,
    imageIdx: 11,
    countryCodes: ['VN'],
    attributes: { weight: '200g', wax: 'Sáp đậu nành', burnTime: '45h' },
  },
  {
    sku: 'MOCK-SKU-VN-013',
    title: 'Áo Polo Nam Cotton Pima Co Giãn Thoáng Khí Coolmate',
    description: 'Chất liệu Cotton Pima sợi dài mềm mịn gấp đôi thông thường, khả năng thấm hút mồ hôi vượt trội, phom Regular Fit tôn dáng nam tính.',
    categorySlug: 'men-fashion',
    price: '380.00',
    stock: 60,
    imageIdx: 5,
    countryCodes: ['VN'],
    options: { size: 'L', color: 'Navy' },
    attributes: { material: 'Cotton Pima 95%, Spandex 5%' },
  },
  {
    sku: 'MOCK-SKU-VN-014',
    title: 'Đèn Bàn LED Rạng Đông Chống Cận Đổi 3 Màu Ánh Sáng',
    description: 'Chip LED SunLike chỉ số hoàn màu CRI 97 cho ánh sáng trung thực như ánh sáng tự nhiên ban ngày, không gây chói lóa bảo vệ thị lực học tập.',
    categorySlug: 'lighting',
    price: '280.00',
    stock: 50,
    imageIdx: 11,
    countryCodes: ['VN'],
    attributes: { cri: 97, brand: 'Rạng Đông', power: '6W' },
  },
  {
    sku: 'MOCK-SKU-VN-015',
    title: 'Thảm Tập Yoga Định Tuyến Cao Su Tự Nhiên PU 5mm',
    description: 'Bề mặt phủ Polyurethane thấm hút mồ hôi chống trơn trượt tối đa, đế cao su thiên nhiên bám sàn chắc chắn, in laser đường kẻ định thế chuẩn xác.',
    categorySlug: 'fitness',
    price: '650.00',
    stock: 30,
    imageIdx: 16,
    countryCodes: ['VN'],
    attributes: { thickness: '5mm', material: 'Natural Rubber & PU' },
  },
  {
    sku: 'MOCK-SKU-VN-016',
    title: 'Mật Ong Rừng U Minh Nguyên Chất Hoa Tràm 500ml (Hết hàng)',
    description: 'Mật ong rừng tự nhiên khai thác tại rừng tràm U Minh Cà Mau, màu vàng cánh gián óng ánh, vị ngọt thanh mát giàu khoáng chất bồi bổ sức khỏe.',
    categorySlug: 'groceries',
    price: '350.00',
    stock: 0,
    imageIdx: 34,
    countryCodes: ['VN'],
    attributes: { origin: 'Rừng U Minh, Cà Mau', volume: '500ml' },
  },
];

// ─── UNITED STATES MARKET SPECIFIC PRODUCTS (US) ───────────────────────────────
export const US_MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-US-001',
    title: 'Silicon Valley Ergonomic High-Back Mesh Office Chair',
    description: 'Designed for intensive desk workflows with dynamic 3D lumbar support, 4D adjustable armrests, breathable dual-layer mesh, and pneumatic height tilt lock.',
    categorySlug: 'furniture',
    price: '6450.00',
    stock: 15,
    imageIdx: 26,
    countryCodes: ['US'],
    attributes: { maxLoad: '300 lbs', warranty: '5 Years', cert: 'BIFMA' },
  },
  {
    sku: 'MOCK-SKU-US-002',
    title: 'Hydro Flask 32 oz Wide Mouth Vacuum Insulated Water Bottle',
    description: 'TempShield double-wall vacuum insulation keeps beverages cold for up to 24 hours or piping hot for 12 hours. Pro-grade 18/8 stainless steel construction.',
    categorySlug: 'fitness',
    price: '1450.00',
    stock: 55,
    imageIdx: 16,
    countryCodes: ['US'],
    attributes: { capacity: '32 oz', material: '18/8 Stainless Steel' },
  },
  {
    sku: 'MOCK-SKU-US-003',
    title: 'Columbia Steens Mountain 2.0 Full-Zip Fleece Jacket',
    description: 'Classic outdoor thermal mid-layer crafted from ultra-plush MTR filament fleece. Zippered hand pockets and stand-up collar for brisk trail mornings.',
    categorySlug: 'men-fashion',
    price: '1950.00',
    stock: 30,
    imageIdx: 2,
    countryCodes: ['US'],
    options: { size: 'M', color: 'Black' },
    attributes: { material: 'MTR Filament Fleece', brand: 'Columbia' },
  },
  {
    sku: 'MOCK-SKU-US-004',
    title: 'California Organic Raw Creamy Almond Butter 16 oz',
    description: 'Dry roasted California-grown organic almonds stone ground into velvety perfection. Zero added oils, preservatives, or refined cane sugars.',
    categorySlug: 'groceries',
    price: '450.00',
    stock: 80,
    imageIdx: 34,
    countryCodes: ['US'],
    attributes: { cert: 'USDA Organic', origin: 'Central Valley, California' },
  },
  {
    sku: 'MOCK-SKU-US-005',
    title: 'Anker 737 GaNPrime 140W 3-Port USB-C Fast Charger',
    description: 'Powers a MacBook Pro 16" to 50% in just 28 minutes. Features dynamic PowerIQ 4.0 power allocation and ActiveShield 2.0 thermal monitoring.',
    categorySlug: 'phones-accessories',
    price: '2890.00',
    stock: 40,
    imageIdx: 17,
    countryCodes: ['US'],
    attributes: { wattage: '140W', tech: 'GaNPrime' },
  },
  {
    sku: 'MOCK-SKU-US-006',
    title: 'Keychron Q1 Pro Custom Wireless Mechanical Keyboard',
    description: 'CNC machined 6063 aluminum body with double-gasket dampening, south-facing RGB, hot-swappable PCB, and QMK/VIA key remapping support.',
    categorySlug: 'computers-peripherals',
    price: '6490.00',
    stock: 20,
    imageIdx: 10,
    countryCodes: ['US'],
    attributes: { switches: 'Gateron Jupiter Brown', body: 'Full Aluminum' },
  },
  {
    sku: 'MOCK-SKU-US-007',
    title: 'Cuisinart Chef\'s Classic Enameled Cast Iron Dutch Oven 5-Qt',
    description: 'Cast iron retains and distributes heat evenly for slow braises, artisanal sourdough bread, and savory stews. Porcelain enamel interior requires no seasoning.',
    categorySlug: 'kitchen',
    price: '3250.00',
    stock: 25,
    imageIdx: 28,
    countryCodes: ['US'],
    attributes: { capacity: '5 Quarts', material: 'Enameled Cast Iron' },
  },
  {
    sku: 'MOCK-SKU-US-008',
    title: 'Levi\'s 511 Slim Fit All-Season Denim Jeans',
    description: 'The definitive modern slim jean cut with room to move. Woven with Levi\'s Flex advanced stretch denim for maximum recovery and comfort.',
    categorySlug: 'men-fashion',
    price: '2250.00',
    stock: 40,
    imageIdx: 5,
    countryCodes: ['US'],
    options: { size: '32x32', color: 'Dark Stonewash' },
    attributes: { fit: '511 Slim', brand: "Levi's" },
  },
  {
    sku: 'MOCK-SKU-US-009',
    title: 'Yeti Hopper Flip 12 Portable Soft Cooler',
    description: 'Puncture-resistant DryHide shell with ColdCell closed-cell rubber foam insulation. HydroLok leakproof zipper seals out ambient summer heat.',
    categorySlug: 'camping',
    price: '8100.00',
    stock: 12,
    imageIdx: 14,
    countryCodes: ['US'],
    attributes: { capacity: '12 Cans', brand: 'Yeti' },
  },
  {
    sku: 'MOCK-SKU-US-010',
    title: 'Shure AONIC 50 Gen 2 Wireless ANC Studio Headphones',
    description: 'Engineered from decades of stage and studio heritage. Features custom 50mm dynamic drivers, spatial audio modes, and up to 45 hours battery life.',
    categorySlug: 'audio',
    price: '11300.00',
    stock: 18,
    imageIdx: 13,
    countryCodes: ['US'],
    attributes: { driver: '50mm', anc: true, battery: '45h' },
  },
  {
    sku: 'MOCK-SKU-US-011',
    title: 'Kiehl\'s Ultra Facial Moisturizing Cream with Squalane 125ml',
    description: 'Iconic 24-hour daily lightweight moisturizer with pure plant-derived squalane and glacial glycoprotein to strengthen the epidermal barrier.',
    categorySlug: 'skincare',
    price: '2190.00',
    stock: 45,
    imageIdx: 15,
    countryCodes: ['US'],
    attributes: { volume: '125ml', skinType: 'All types' },
  },
  {
    sku: 'MOCK-SKU-US-012',
    title: 'KitchenAid Artisan 5-Quart Tilt-Head Stand Mixer',
    description: 'Durable all-metal construction with 10 speeds and planetary mixing action that touches 59 points per bowl rotation for thorough ingredient blending.',
    categorySlug: 'kitchen',
    price: '12900.00',
    stock: 10,
    imageIdx: 28,
    countryCodes: ['US'],
    attributes: { capacity: '5 Quarts', speeds: 10, power: '325W' },
  },
  {
    sku: 'MOCK-SKU-US-013',
    title: 'Philips Hue White & Color Ambiance Smart LED Table Lamp',
    description: '16 million dimmable colors and warm-to-cool daylight settings (2000K-6500K). Syncs seamlessly with Apple HomeKit, Google Home, and Alexa.',
    categorySlug: 'lighting',
    price: '2890.00',
    stock: 25,
    imageIdx: 11,
    countryCodes: ['US'],
    attributes: { protocol: 'Zigbee & Bluetooth', brightness: '800 Lumens' },
  },
  {
    sku: 'MOCK-SKU-US-014',
    title: 'Nike Air Zoom Pegasus 40 Road Running Shoes',
    description: 'Responsive everyday running staple featuring dual Zoom Air units and resilient Nike React foam cushioning for a springy transition.',
    categorySlug: 'footwear',
    price: '4200.00',
    stock: 35,
    imageIdx: 9,
    countryCodes: ['US'],
    options: { size: '10.5', color: 'White/Silver' },
    attributes: { cushioning: 'Nike React', drop: '10mm' },
  },
  {
    sku: 'MOCK-SKU-US-015',
    title: 'Blue Bottle Coffee Bella Donovan Whole Bean Dark Roast 12 oz',
    description: 'Sophisticated organic dark roast with opulent notes of raspberry, chocolate mousse, and cedarwood. Roasted fresh in Oakland, California.',
    categorySlug: 'beverages',
    price: '680.00',
    stock: 75,
    imageIdx: 36,
    countryCodes: ['US'],
    attributes: { roast: 'Dark', weight: '12 oz (340g)', origin: 'Oakland, CA' },
  },
  {
    sku: 'MOCK-SKU-US-016',
    title: 'Patagonia Black Hole 25L Recycled Daypack (Backordered)',
    description: 'Burly 100% recycled polyester ripstop with highly weather-resistant TPU-film laminate. Built to handle rugged daily commutes and backcountry treks.',
    categorySlug: 'accessories',
    price: '4850.00',
    stock: 0,
    imageIdx: 14,
    countryCodes: ['US'],
    attributes: { volume: '25L', material: '100% Recycled Polyester' },
  },
];

// ─── SINGAPORE MARKET SPECIFIC PRODUCTS (SG) ───────────────────────────────────
export const SINGAPORE_MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-SG-001',
    title: 'TWG Tea 1837 Black Tea Haute Couture Signature Gift Tin 100g',
    description: 'A timeless classic black tea blend with delicate floral undertones, ripe berries, and subtle hints of anise and caramel from the luxury Singapore tea house.',
    categorySlug: 'beverages',
    price: '1050.00',
    stock: 50,
    imageIdx: 36,
    countryCodes: ['SG'],
    attributes: { brand: 'TWG Tea', weight: '100g', type: 'Loose Leaf' },
  },
  {
    sku: 'MOCK-SKU-SG-002',
    title: 'Charles & Keith Structured Trapeze Handbag in Matte Taupe',
    description: 'Sleek geometric silhouette finished with metallic hardware accents. Features an adjustable detachable shoulder strap and secure zip-top closure.',
    categorySlug: 'women-fashion',
    price: '2190.00',
    stock: 30,
    imageIdx: 1,
    countryCodes: ['SG'],
    attributes: { brand: 'Charles & Keith', material: 'Faux Leather' },
  },
  {
    sku: 'MOCK-SKU-SG-003',
    title: 'Tiger Balm Active Muscle Gel & Pain Relief Ointment Duo Pack',
    description: 'Heritage soothing herbal formulation incorporating camphor, menthol, and cajuput essential oil for fast-acting muscular ache and joint comfort.',
    categorySlug: 'fitness',
    price: '420.00',
    stock: 90,
    imageIdx: 16,
    countryCodes: ['SG'],
    attributes: { brand: 'Tiger Balm', origin: 'Singapore' },
  },
  {
    sku: 'MOCK-SKU-SG-004',
    title: 'Ya Kun Kaya Traditional Hainanese Coconut Egg Toast Jam 290g',
    description: 'Authentic Singapore breakfast favorite since 1944. Slow-stirred coconut milk, fresh pandan leaves, and cage-free eggs for fragrant toast spread.',
    categorySlug: 'groceries',
    price: '190.00',
    stock: 120,
    imageIdx: 34,
    countryCodes: ['SG'],
    attributes: { brand: 'Ya Kun', weight: '290g', flavor: 'Pandan Kaya' },
  },
  {
    sku: 'MOCK-SKU-SG-005',
    title: 'Creative Outlier Pro Hybrid ANC True Wireless Earbuds 60h Playtime',
    description: 'Equipped with six ambient microphones for hybrid active noise cancellation, graphene-coated diaphragm drivers, and low-latency gaming mode.',
    categorySlug: 'audio',
    price: '2850.00',
    stock: 35,
    imageIdx: 13,
    countryCodes: ['SG'],
    attributes: { batteryTotal: '60h', waterResistance: 'IPX5' },
  },
  {
    sku: 'MOCK-SKU-SG-006',
    title: 'Secretlab TITAN Evo Ergonomic Gaming Chair SoftWeave Fabric',
    description: 'Proprietary 4-way L-ADAPT lumbar support system with magnetic memory foam head pillow and cold-cure ergonomic seat base cushioning.',
    categorySlug: 'furniture',
    price: '14900.00',
    stock: 10,
    imageIdx: 26,
    countryCodes: ['SG'],
    attributes: { upholstery: 'SoftWeave Plus', warranty: '5 Years' },
  },
  {
    sku: 'MOCK-SKU-SG-007',
    title: 'Bacha Coffee Seville Orange Fine Flavoured 100% Arabica Beans 250g',
    description: 'Grand Moka heritage roast infused with lively citrus zests of Seville oranges and warm spiced cracked cacao nibs.',
    categorySlug: 'beverages',
    price: '1280.00',
    stock: 45,
    imageIdx: 36,
    countryCodes: ['SG'],
    attributes: { brand: 'Bacha Coffee', weight: '250g', beans: '100% Arabica' },
  },
  {
    sku: 'MOCK-SKU-SG-008',
    title: 'OmniDesk Pro 2024 Dual Motor Electric Standing Desk 150cm',
    description: 'Heavy-duty steel three-stage frame with smart OLED controller, anti-collision sensor, and scratch-resistant solid bamboo ergonomic curved desktop.',
    categorySlug: 'furniture',
    price: '17900.00',
    stock: 8,
    imageIdx: 26,
    countryCodes: ['SG'],
    attributes: { desktop: 'Bamboo 150x75cm', motors: 'Dual Motor' },
  },
  {
    sku: 'MOCK-SKU-SG-009',
    title: 'IRVINS Salted Egg Crispy Salmon Skin Snack Big Pouch 105g',
    description: 'Dangerously addictive crispy deep-fried salmon skin seasoned with golden salted egg yolks, fragrant curry leaves, and vibrant red bird\'s eye chillies.',
    categorySlug: 'snacks',
    price: '280.00',
    stock: 110,
    imageIdx: 3,
    countryCodes: ['SG'],
    attributes: { brand: 'IRVINS', weight: '105g', halal: true },
  },
  {
    sku: 'MOCK-SKU-SG-010',
    title: 'Razer DeathAdder V3 Pro Ultra-Lightweight Wireless Gaming Mouse',
    description: 'Weighing only 63 grams with Razer Focus Pro 30K Optical Sensor and Gen-3 Optical Mouse Switches rated for 90 million clicks.',
    categorySlug: 'computers-peripherals',
    price: '3990.00',
    stock: 25,
    imageIdx: 10,
    countryCodes: ['SG'],
    attributes: { weight: '63g', dpi: 30000, wireless: 'HyperSpeed' },
  },
  {
    sku: 'MOCK-SKU-SG-011',
    title: 'Eu Yan Sang Bird Nest with Rock Sugar Wellness Gift Pack 6x70g',
    description: '100% natural superior cave bird\'s nest gently double-boiled with pure rock sugar solution. Nourishes respiratory health and revitalizes skin radiance.',
    categorySlug: 'skincare',
    price: '1650.00',
    stock: 40,
    imageIdx: 15,
    countryCodes: ['SG'],
    attributes: { brand: 'Eu Yan Sang', pack: '6x70g bottles' },
  },
  {
    sku: 'MOCK-SKU-SG-012',
    title: 'Beyond The Vines Micro Dumpling Bag in Cobalt Blue',
    description: 'Crafted from textured water-resistant crinkled nylon with short carry handles and an adjustable crossbody strap. Folds into its own interior pocket.',
    categorySlug: 'accessories',
    price: '1880.00',
    stock: 28,
    imageIdx: 14,
    countryCodes: ['SG'],
    attributes: { brand: 'Beyond The Vines', material: 'Water-Resistant Nylon' },
  },
  {
    sku: 'MOCK-SKU-SG-013',
    title: 'Dyson Supersonic Nural Intelligent Sensor Hair Dryer',
    description: 'Equipped with Nural sensors that automatically adapt heat and airflow to protect scalp moisture barrier and enhance natural hair shine.',
    categorySlug: 'beauty',
    price: '16500.00',
    stock: 15,
    imageIdx: 15,
    countryCodes: ['SG'],
    attributes: { tech: 'Scalp Protect Mode', wattage: '1600W' },
  },
  {
    sku: 'MOCK-SKU-SG-014',
    title: 'Tiger Beer Heritage Collector Vintage Glass Set (Pack of 2)',
    description: 'Commemorative heavy-base gold rimmed pub glasses celebrating Singapore\'s world-famous tropical lager heritage since 1932.',
    categorySlug: 'home-living',
    price: '590.00',
    stock: 60,
    imageIdx: 3,
    countryCodes: ['SG'],
    attributes: { capacity: '500ml each', material: 'Tempered Glass' },
  },
  {
    sku: 'MOCK-SKU-SG-015',
    title: 'OSIM uCozy 3D Targeted Heated Neck & Shoulder Massager',
    description: 'Dual directional kneading nodes replicate human hands to release chronic cervical muscle tension with soothing therapeutic infrared warmth.',
    categorySlug: 'home-living',
    price: '3250.00',
    stock: 20,
    imageIdx: 8,
    countryCodes: ['SG'],
    attributes: { brand: 'OSIM', heating: true },
  },
  {
    sku: 'MOCK-SKU-SG-016',
    title: 'Sunday Bedding 100% French Flax Linen Fitted Sheet Set (Out of Stock)',
    description: 'Pre-washed French flax linen bedding that becomes softer with every wash. Naturally temperature-regulating for tropical humid evenings.',
    categorySlug: 'home-living',
    price: '5200.00',
    stock: 0,
    imageIdx: 27,
    countryCodes: ['SG'],
    attributes: { material: '100% French Flax', threadCount: '165 GSM' },
  },
];

// ─── MALAYSIA MARKET SPECIFIC PRODUCTS (MY) ────────────────────────────────────
export const MALAYSIA_MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-MY-001',
    title: 'Royal Selangor Hand-Cast Pewter Heritage Beer Mug 400ml',
    description: 'Hand-hammered high-grade pewter tankard from the renowned Malaysian heritage foundry established in 1885. Keeps craft brews refreshingly cool.',
    categorySlug: 'home-living',
    price: '3200.00',
    stock: 20,
    imageIdx: 3,
    countryCodes: ['MY'],
    attributes: { brand: 'Royal Selangor', material: 'Pewter', capacity: '400ml' },
  },
  {
    sku: 'MOCK-SKU-MY-002',
    title: 'BOH Cameron Highlands Pure Broken Orange Pekoe Tea 250g',
    description: 'Grown on the misty emerald highlands of Pahang at 1,500 meters altitude. Full-bodied rich amber liquor with invigorating aroma and bright brisk finish.',
    categorySlug: 'beverages',
    price: '180.00',
    stock: 85,
    imageIdx: 36,
    countryCodes: ['MY'],
    attributes: { origin: 'Cameron Highlands', weight: '250g', grade: 'BOP' },
  },
  {
    sku: 'MOCK-SKU-MY-003',
    title: 'OldTown White Coffee 3-in-1 Classic Ipoh Roast (15 Sticks)',
    description: 'Traditional slow-roasted coffee beans infused with rich creamer and balanced sweetness for that signature velvety froth loved across Malaysia.',
    categorySlug: 'beverages',
    price: '150.00',
    stock: 130,
    imageIdx: 36,
    countryCodes: ['MY'],
    attributes: { brand: 'OldTown', origin: 'Ipoh, Perak', count: '15 sticks' },
  },
  {
    sku: 'MOCK-SKU-MY-004',
    title: 'Musang King Premium Freeze-Dried Pure Durian Crisps 100g',
    description: '100% natural Grade AAA Raub Musang King durian pulp freeze-dried under vacuum technology to lock in the intense creamy bittersweet flavor and aroma.',
    categorySlug: 'snacks',
    price: '420.00',
    stock: 70,
    imageIdx: 34,
    countryCodes: ['MY'],
    attributes: { variety: 'Musang King D197', origin: 'Raub, Pahang' },
  },
  {
    sku: 'MOCK-SKU-MY-005',
    title: 'Kapten Batik Hand-Blocked Silk Contemporary Casual Shirt',
    description: 'Modern relaxed silhouette tailored from hand-blocked natural silk featuring heritage Terengganu floral geometric batik motifs.',
    categorySlug: 'men-fashion',
    price: '2800.00',
    stock: 25,
    imageIdx: 5,
    countryCodes: ['MY'],
    options: { size: 'L', pattern: 'Terengganu Blue' },
    attributes: { brand: 'Kapten Batik', craft: 'Hand-Blocked Batik' },
  },
  {
    sku: 'MOCK-SKU-MY-006',
    title: 'Tanamera Cold-Pressed Organic Virgin Coconut Oil 100ml',
    description: 'Extra virgin raw coconut oil unrefined without heat or chemicals. Ideal as a deeply hydrating tropical hair mask and soothing natural skin emollient.',
    categorySlug: 'skincare',
    price: '320.00',
    stock: 60,
    imageIdx: 15,
    countryCodes: ['MY'],
    attributes: { brand: 'Tanamera', volume: '100ml', method: 'Cold-Pressed' },
  },
  {
    sku: 'MOCK-SKU-MY-007',
    title: 'Fipper Wide Classic Natural Rubber Beach Slippers',
    description: '100% biodegradable Thai-Malaysian natural rubber flip-flops. Non-slip anti-bacterial textured sole with signature dual-tone contrast toe strap.',
    categorySlug: 'footwear',
    price: '180.00',
    stock: 95,
    imageIdx: 9,
    countryCodes: ['MY'],
    options: { size: 'UK 9', color: 'Navy Yellow' },
    attributes: { material: '100% Natural Rubber', brand: 'Fipper' },
  },
  {
    sku: 'MOCK-SKU-MY-008',
    title: 'Christy Ng Minimalist Vegan Leather Daily Work Tote Bag',
    description: 'Spacious everyday tote with structured base and gold-tone magnetic snap closure. Fits a 14-inch laptop and daily makeup essentials effortlessly.',
    categorySlug: 'accessories',
    price: '1350.00',
    stock: 35,
    imageIdx: 1,
    countryCodes: ['MY'],
    attributes: { brand: 'Christy Ng', material: 'Microfiber Vegan Leather' },
  },
  {
    sku: 'MOCK-SKU-MY-009',
    title: 'Bonia Monogram Embossed Leather Crossbody Wallet Bag',
    description: 'Crafted in monogram-embossed split calf leather featuring multiple interior accordion card slots and detachable chain-link crossbody strap.',
    categorySlug: 'accessories',
    price: '4250.00',
    stock: 18,
    imageIdx: 1,
    countryCodes: ['MY'],
    attributes: { brand: 'Bonia', material: 'Embossed Leather' },
  },
  {
    sku: 'MOCK-SKU-MY-010',
    title: 'Eureka Gourmet Popcorn Rich Salted Egg Canister 140g',
    description: 'Round mushroom popcorn kernels evenly glazed with rich creamy salted egg seasoning and a hint of sweet curry leave fragrance.',
    categorySlug: 'snacks',
    price: '160.00',
    stock: 110,
    imageIdx: 3,
    countryCodes: ['MY'],
    attributes: { brand: 'Eureka', weight: '140g', nonGmo: true },
  },
  {
    sku: 'MOCK-SKU-MY-011',
    title: 'Edifier S880DB Hi-Res Certified Bluetooth Bookshelf Speakers',
    description: 'XMOS processor with USB audio decoding up to 192kHz/24-bit. Titanium dome tweeters and 3.75-inch metal diaphragm mid-bass drivers in wooden enclosures.',
    categorySlug: 'audio',
    price: '6800.00',
    stock: 15,
    imageIdx: 6,
    countryCodes: ['MY'],
    attributes: { certification: 'Hi-Res Audio', power: '88W RMS' },
  },
  {
    sku: 'MOCK-SKU-MY-012',
    title: 'Khind Anshin Healthy Double Boiler with Ceramic Pots 3.2L',
    description: 'Even indirect steam heating preserves vital nutrients and flavors of slow-simmered herbal tonics, collagen soups, and bird\'s nest desserts.',
    categorySlug: 'kitchen',
    price: '1950.00',
    stock: 25,
    imageIdx: 28,
    countryCodes: ['MY'],
    attributes: { capacity: '3.2L', brand: 'Khind' },
  },
  {
    sku: 'MOCK-SKU-MY-013',
    title: 'Ogawa Smart Relaxe Portable Cordless Massage Pillow',
    description: 'Rechargeable heated shiatsu massage cushion designed for ergonomic spinal relief in home armchairs, office chairs, and long car rides.',
    categorySlug: 'home-living',
    price: '1790.00',
    stock: 30,
    imageIdx: 8,
    countryCodes: ['MY'],
    attributes: { brand: 'Ogawa', wireless: true, heating: true },
  },
  {
    sku: 'MOCK-SKU-MY-014',
    title: 'Julie\'s Peanut Butter Sandwich Biscuits Tub 360g',
    description: 'Golden baked savoury round biscuits filled with aromatic creamy roasted peanut butter cream. Malaysia\'s beloved teatime pantry essential.',
    categorySlug: 'snacks',
    price: '140.00',
    stock: 140,
    imageIdx: 34,
    countryCodes: ['MY'],
    attributes: { brand: "Julie's", weight: '360g', halal: true },
  },
  {
    sku: 'MOCK-SKU-MY-015',
    title: 'Cheong Kim Chuan Penang Traditional White Curry Paste 200g',
    description: 'Authentic Penang hawker recipe combining dried chillies, lemongrass, galangal, and fragrant roasted spices for authentic white curry mee broth.',
    categorySlug: 'groceries',
    price: '120.00',
    stock: 120,
    imageIdx: 3,
    countryCodes: ['MY'],
    attributes: { origin: 'Penang', weight: '200g' },
  },
  {
    sku: 'MOCK-SKU-MY-016',
    title: 'Royal Selangor Sovereign Pewter Chess Set Limited Edition (Out of Stock)',
    description: 'Solid hand-cast and polished pewter chessmen depicting historical maritime explorers on a solid nyatoh wood presentation playing board.',
    categorySlug: 'toys',
    price: '14500.00',
    stock: 0,
    imageIdx: 4,
    countryCodes: ['MY'],
    attributes: { brand: 'Royal Selangor', material: 'Pewter & Nyatoh Wood' },
  },
];

// All mock products across global and regional markets
export const ALL_MOCK_PRODUCTS: MockProductDef[] = [
  ...GLOBAL_MOCK_PRODUCTS,
  ...TAIWAN_MOCK_PRODUCTS,
  ...VIETNAM_MOCK_PRODUCTS,
  ...US_MOCK_PRODUCTS,
  ...SINGAPORE_MOCK_PRODUCTS,
  ...MALAYSIA_MOCK_PRODUCTS,
];

export async function seedMockProducts(dataSource: DataSource, isReset = false): Promise<void> {
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && isReset) {
    throw new Error('SECURITY GUARD: Refusing to reset mock products in production environment!');
  }

  const productsRepo = dataSource.getRepository(Product);
  const variantsRepo = dataSource.getRepository(Variant);
  const shopsRepo = dataSource.getRepository(Shop);
  const warehousesRepo = dataSource.getRepository(Warehouse);
  const whInvRepo = dataSource.getRepository(WarehouseInventory);
  const categoriesRepo = dataSource.getRepository(Category);

  const mockSkus = ALL_MOCK_PRODUCTS.map((p) => p.sku);

  if (isReset) {
    console.log('[RESET] Removing existing mock products and inventory...');
    const existingVariants = await variantsRepo.find({ where: { sku: In(mockSkus) } });
    if (existingVariants.length > 0) {
      const variantIds = existingVariants.map((v) => v.id);
      const productIds = Array.from(new Set(existingVariants.map((v) => v.productId)));

      await whInvRepo.delete({ variantId: In(variantIds) });
      await variantsRepo.delete({ id: In(variantIds) });
      await productsRepo.delete({ id: In(productIds) });
      console.log(`[RESET] Cleaned up ${productIds.length} mock products and ${variantIds.length} variants.`);
    } else {
      console.log('[RESET] No existing mock products found.');
    }
    return;
  }

  // 1. Find or verify approved shop
  let shop = await shopsRepo.findOne({ where: { status: ShopStatus.APPROVED } });
  if (!shop) {
    console.log('No approved shop found. Looking for any shop...');
    shop = await shopsRepo.findOne({ where: {} });
  }
  if (!shop) {
    throw new Error('Cannot seed products: No shop found in database. Run `pnpm seed:users` or `pnpm seed:demo` first.');
  }

  console.log(`Target Shop: "${shop.name}" (${shop.id})`);

  // 2. Find or verify warehouse
  let warehouse = await warehousesRepo.findOne({ where: { shopId: shop.id } });
  if (!warehouse) {
    warehouse = await warehousesRepo.save(
      warehousesRepo.create({
        shopId: shop.id,
        code: 'KHO-MOCK',
        address: 'Kho Mẫu Trung Tâm, Hà Nội',
        countryCode: 'VN',
      }),
    );
    console.log(`Created warehouse: ${warehouse.code} (${warehouse.id})`);
  }

  // 3. Upsert products and variants
  console.log(`Seeding ${ALL_MOCK_PRODUCTS.length} multi-market mock products (idempotent upsert)...`);
  let createdCount = 0;
  let updatedCount = 0;

  for (const item of ALL_MOCK_PRODUCTS) {
    const targetCountries = item.countryCodes && item.countryCodes.length > 0
      ? item.countryCodes
      : GLOBAL_MARKETS;

    // Resolve category id (falls back to existing or default)
    let cat = await categoriesRepo.findOne({ where: { slug: item.categorySlug } });
    if (!cat) {
      cat = await categoriesRepo.findOne({ where: { id: `cat-${item.categorySlug}` } });
    }
    const catId = cat ? cat.id : 'cat-electronics';

    // Check existing variant by SKU
    let variant = await variantsRepo.findOne({ where: { shopId: shop.id, sku: item.sku } });
    let product: Product;

    if (variant) {
      product = (await productsRepo.findOne({ where: { id: variant.productId } }))!;
      if (product) {
        product.title = item.title;
        product.description = item.description;
        product.categoryId = catId;
        product.status = ProductStatus.ACTIVE;
        product.images = [PLACEHOLDER_IMG(item.imageIdx)];
        product.attributes = item.attributes ?? null;
        product.countryCodes = targetCountries;
        await productsRepo.save(product);
      }
      variant.sellingPrice = item.price;
      variant.options = item.options ?? null;
      variant.images = [PLACEHOLDER_IMG(item.imageIdx)];
      await variantsRepo.save(variant);
      updatedCount++;
    } else {
      // Check existing product by title in this shop
      let existingProd = await productsRepo.findOne({ where: { shopId: shop.id, title: item.title } });
      if (!existingProd) {
        existingProd = await productsRepo.save(
          productsRepo.create({
            shopId: shop.id,
            title: item.title,
            description: item.description,
            categoryId: catId,
            images: [PLACEHOLDER_IMG(item.imageIdx)],
            attributes: item.attributes ?? null,
            status: ProductStatus.ACTIVE,
            countryCodes: targetCountries,
            ratingAvg: '4.85',
            reviewCount: 16,
          }),
        );
      } else {
        existingProd.countryCodes = targetCountries;
        existingProd.categoryId = catId;
        await productsRepo.save(existingProd);
      }
      product = existingProd;

      variant = await variantsRepo.save(
        variantsRepo.create({
          shopId: shop.id,
          productId: product.id,
          sku: item.sku,
          sellingPrice: item.price,
          options: item.options ?? null,
          images: [PLACEHOLDER_IMG(item.imageIdx)],
          isEnrollmentPackage: false,
        }),
      );
      createdCount++;
    }

    // 4. Update warehouse inventory
    let whInv = await whInvRepo.findOne({
      where: { warehouseId: warehouse.id, variantId: variant.id },
    });
    if (!whInv) {
      whInv = whInvRepo.create({
        warehouseId: warehouse.id,
        variantId: variant.id,
        availableStock: item.stock,
        reservedStock: 0,
      });
    } else {
      whInv.availableStock = item.stock;
    }
    await whInvRepo.save(whInv);
  }

  console.log(`\nMulti-market product seeding complete:`);
  console.log(`  - Created / Initialized: ${createdCount}`);
  console.log(`  - Updated / Maintained:  ${updatedCount}`);
  console.log(`  - Total products ready:  ${ALL_MOCK_PRODUCTS.length}`);
  console.log(`\nBreakdown by Market:`);
  for (const m of GLOBAL_MARKETS) {
    const count = ALL_MOCK_PRODUCTS.filter((p) => p.countryCodes?.includes(m)).length;
    console.log(`  - Market [${m}]: ${count} products available`);
  }
}

async function main(): Promise<void> {
  const isReset = process.argv.includes('--reset');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not defined in environment. Skipping database seed.');
    return;
  }

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [User, Shop, Category, Product, Variant, Warehouse, WarehouseInventory],
    synchronize: false,
  });

  try {
    await dataSource.initialize();
    await seedMockProducts(dataSource, isReset);
    await dataSource.destroy();
  } catch (err: unknown) {
    if (dataSource.isInitialized) await dataSource.destroy();
    console.error('Error during mock product seeding:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
