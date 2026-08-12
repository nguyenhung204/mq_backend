import 'dotenv/config';
import { DataSource } from 'typeorm';
import {
  FX_BASE_CURRENCY,
  FX_SEED_NOTE,
  buildFxSeedRateRows,
} from '../common/constants/currency.constants';
import { FxRate } from '../modules/fx/entities/fx-rate.entity';

export async function seedFxRates(dataSource: DataSource): Promise<void> {
  const repo = dataSource.getRepository(FxRate);
  const effectiveAt = new Date();
  const rows = buildFxSeedRateRows();

  console.log('Seeding FX rates (TWD base)...');

  for (const { quote, rate } of rows) {
    const existing = await repo.findOne({
      where: { baseCurrency: FX_BASE_CURRENCY, quoteCurrency: quote },
      order: { effectiveAt: 'DESC' },
    });
    if (existing) {
      console.log(`  skip     ${quote.padEnd(4)} (already seeded)`);
      continue;
    }

    await repo.save(
      repo.create({
        baseCurrency: FX_BASE_CURRENCY,
        quoteCurrency: quote,
        rate: String(rate),
        effectiveAt,
        source: 'seed',
        createdBy: null,
        note: FX_SEED_NOTE,
      }),
    );
    console.log(`  created  ${quote.padEnd(4)} rate=${rate}`);
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [FxRate],
    synchronize: process.env.TYPEORM_SYNC === 'true',
  });

  await dataSource.initialize();
  await seedFxRates(dataSource);
  await dataSource.destroy();
  console.log('\nDone.');
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
