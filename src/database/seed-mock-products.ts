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
  options?: Record<string, string>;
  attributes?: Record<string, unknown>;
}

export const MOCK_PRODUCTS: MockProductDef[] = [
  {
    sku: 'MOCK-SKU-001',
    title: 'MQ Heritage Leather Tote',
    description: 'Handcrafted full-grain leather tote with minimalist silhouette. Designed for everyday carry with reinforced handles and interior organization pockets.',
    categorySlug: 'accessories',
    price: '189.00',
    stock: 25,
    imageIdx: 1,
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
    attributes: { capacity: '10000mAh', output: '15W MagSafe / 20W Type-C' },
  },
  {
    sku: 'MOCK-SKU-018',
    title: 'MQ Braided Fast-Charging Cable Set',
    description: 'Durable reinforced aramid fiber braided cables with 240W USB-C charging capability and anodized aluminum connector housings.',
    categorySlug: 'phones-accessories',
    price: '35.00',
    stock: 80,
    imageIdx: 18,
    attributes: { length: '2m + 1m', rating: '240W PD' },
  },
  {
    sku: 'MOCK-SKU-019',
    title: 'MQ Ergonomic Split Mechanical Keyboard',
    description: 'Custom tactile mechanical keyboard with hot-swappable switches, PBT double-shot keycaps, and aircraft-grade aluminum top plate.',
    categorySlug: 'computers-peripherals',
    price: '179.00',
    stock: 25,
    imageIdx: 19,
    attributes: { switches: 'Gateron Brown', layout: '75%' },
  },
  {
    sku: 'MOCK-SKU-020',
    title: 'MQ Aluminum 7-in-1 USB-C Hub',
    description: 'Precision-milled aerospace aluminum multi-port adapter with 4K@60Hz HDMI, 100W Power Delivery, SD/MicroSD readers, and USB 3.2 Gen 2 ports.',
    categorySlug: 'computers-peripherals',
    price: '69.00',
    stock: 50,
    imageIdx: 20,
    attributes: { powerDelivery: '100W', video: '4K@60Hz HDMI' },
  },
  {
    sku: 'MOCK-SKU-021',
    title: 'MQ Portable Waterproof Bluetooth Speaker',
    description: 'Rugged IP67 dustproof and waterproof speaker with 360-degree expansive soundstage and integrated silicone carry strap.',
    categorySlug: 'audio',
    price: '119.00',
    stock: 40,
    imageIdx: 21,
    attributes: { ipRating: 'IP67', battery: '14h' },
  },
  {
    sku: 'MOCK-SKU-022',
    title: 'MQ Classic Oxford Cotton Shirt',
    description: 'Heavyweight organic Oxford cotton button-down shirt with mother-of-pearl buttons and single chest pocket.',
    categorySlug: 'men-fashion',
    price: '95.00',
    stock: 50,
    imageIdx: 22,
    options: { size: 'L', color: 'White' },
    attributes: { material: '100% Organic Cotton', collar: 'Button-Down' },
  },
  {
    sku: 'MOCK-SKU-023',
    title: 'MQ Minimalist Low-Top Leather Sneakers',
    description: 'Full-grain Italian Nappa leather low-top sneakers with calfskin lining and stitched Margom rubber soles.',
    categorySlug: 'footwear',
    price: '165.00',
    stock: 35,
    imageIdx: 23,
    options: { size: '42', color: 'All-White' },
    attributes: { upper: 'Italian Nappa Leather', lining: 'Calfskin' },
  },
  {
    sku: 'MOCK-SKU-024',
    title: 'MQ Mid-Century Solid Oak Armchair',
    description: 'Handcrafted solid white oak frame with high-resilience foam cushioning upholstered in textured wool bouclé fabric.',
    categorySlug: 'furniture',
    price: '420.00',
    stock: 15,
    imageIdx: 24,
    attributes: { wood: 'Solid White Oak', upholstery: 'Wool Bouclé' },
  },
  {
    sku: 'MOCK-SKU-025',
    title: 'MQ Minimalist Walnut Bedside Table',
    description: 'Solid American black walnut nightstand featuring a soft-close single drawer and integrated cable management pass-through.',
    categorySlug: 'furniture',
    price: '195.00',
    stock: 20,
    imageIdx: 25,
    attributes: { wood: 'American Walnut', dimensions: '45x40x50cm' },
  },
  {
    sku: 'MOCK-SKU-026',
    title: 'MQ Non-Stick Cast Aluminum Pan 28cm',
    description: 'Professional-grade heavy cast aluminum skillet with 5-layer Swiss titanium reinforced non-stick coating and ergonomic stay-cool handle.',
    categorySlug: 'kitchen',
    price: '85.00',
    stock: 40,
    imageIdx: 26,
    attributes: { diameter: '28cm', coating: 'Swiss Titanium Non-Stick' },
  },
  {
    sku: 'MOCK-SKU-027',
    title: 'MQ Niacinamide Barrier Restoring Serum',
    description: 'Concentrated 10% Niacinamide and 2% Zinc PCA clarifying serum designed to refine pores and strengthen lipid moisture barrier.',
    categorySlug: 'skincare',
    price: '68.00',
    stock: 60,
    imageIdx: 27,
    attributes: { volume: '30ml', active: '10% Niacinamide, Zinc PCA' },
  },
  {
    sku: 'MOCK-SKU-028',
    title: 'MQ Velvet Matte Long-Wear Lipstick',
    description: 'Weightless velvety matte lipstick infused with camellia seed oil for all-day comfort and intense pigment payoff.',
    categorySlug: 'makeup',
    price: '42.00',
    stock: 55,
    imageIdx: 28,
    options: { shade: 'Ruby Velvet' },
    attributes: { finish: 'Velvet Matte', weight: '3.8g' },
  },
  {
    sku: 'MOCK-SKU-029',
    title: 'MQ Architectural Wooden Block Set',
    description: '100-piece natural beechwood building blocks finished with non-toxic water-based beeswax, inspiring geometric creativity and motor skills.',
    categorySlug: 'building-toys',
    price: '72.00',
    stock: 35,
    imageIdx: 29,
    attributes: { pieces: 100, material: 'Sustainable Beechwood' },
  },
  {
    sku: 'MOCK-SKU-030',
    title: 'MQ Modular Mechanical STEM Gear Kit',
    description: 'Hands-on engineering kit featuring interlocking gears, pulleys, and linkage mechanisms to explore physics and kinematics.',
    categorySlug: 'building-toys',
    price: '89.00',
    stock: 30,
    imageIdx: 30,
    attributes: { ageGroup: '8+', pieces: 140 },
  },
  {
    sku: 'MOCK-SKU-031',
    title: 'MQ Carbon-Fiber Throwing Glider',
    description: 'Precision aerodynamic glider crafted from ultra-resilient carbon-reinforced foam. Up to 50 meters smooth gliding distance.',
    categorySlug: 'outdoor-toys',
    price: '45.00',
    stock: 45,
    imageIdx: 31,
    attributes: { wingspan: '48cm', material: 'EPP & Carbon Fiber' },
  },
  {
    sku: 'MOCK-SKU-032',
    title: 'MQ Ultralight 2-Person Dome Tent',
    description: 'Freestanding 3-season backpacking tent with 20D ripstop silicone-coated nylon rainfly, aluminum poles, and taped waterproof seams.',
    categorySlug: 'camping',
    price: '240.00',
    stock: 20,
    imageIdx: 32,
    attributes: { capacity: '2-Person', weight: '1.45kg', waterproof: '3000mm' },
  },
  {
    sku: 'MOCK-SKU-033',
    title: 'MQ Neoprene Dumbbell Pair 5kg',
    description: 'Cast iron core dumbbells with comfortable non-slip hexagonal neoprene coating, preventing rolling and floor scuffing.',
    categorySlug: 'fitness',
    price: '55.00',
    stock: 30,
    imageIdx: 33,
    attributes: { weight: '2 x 5kg', coating: 'Neoprene' },
  },
  {
    sku: 'MOCK-SKU-034',
    title: 'MQ Hardcover Contemporary Fiction Novel',
    description: 'First edition hardcover featuring foil-stamped spine, acid-free archival paper, and award-winning modern literary storytelling.',
    categorySlug: 'fiction',
    price: '32.00',
    stock: 50,
    imageIdx: 34,
    attributes: { format: 'Hardcover', pages: 384, publisher: 'MQ Press' },
  },
  {
    sku: 'MOCK-SKU-035',
    title: 'MQ Visual Architecture & Design Systems',
    description: 'Comprehensive monograph exploring contemporary spatial design, typography, and sustainable architectural case studies.',
    categorySlug: 'education-books',
    price: '48.00',
    stock: 40,
    imageIdx: 35,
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
    attributes: { weight: '150g', flavor: 'Black Truffle & Sea Salt' },
  },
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

  const mockSkus = MOCK_PRODUCTS.map((p) => p.sku);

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
        warehouseType: 'SHOP',
      }),
    );
    console.log(`Created warehouse: ${warehouse.code} (${warehouse.id})`);
  }

  // 3. Upsert products and variants
  console.log(`Seeding ${MOCK_PRODUCTS.length} mock products (idempotent upsert)...`);
  let createdCount = 0;
  let updatedCount = 0;

  for (const item of MOCK_PRODUCTS) {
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
            countryCodes: ['VN'],
            ratingAvg: '4.80',
            reviewCount: 12,
          }),
        );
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

  console.log(`\nMock product seeding complete:`);
  console.log(`  - Created / Initialized: ${createdCount}`);
  console.log(`  - Updated / Maintained:  ${updatedCount}`);
  console.log(`  - Total products ready:  ${MOCK_PRODUCTS.length}`);
  console.log(`\nViewable in Storefront (/shop) and editable in Seller Studio (/seller/products).`);
}

async function main(): Promise<void> {
  const isReset = process.argv.includes('--reset');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not defined in environment. Skipping database seed (frontend static mocks remain available).');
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

