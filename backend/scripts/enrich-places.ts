import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlaceEnrichmentService } from '../src/modules/places/services/place-enrichment.service';
import { PlacesService } from '../src/modules/places/places.service';
import { PLACE_ENRICHMENT_CONFIG } from '../src/modules/places/places.constants';
import { AppLocale, isSupportedLocale } from '../src/common/i18n/locale.util';

interface CliArgs {
  limit: number;
  areaId?: number;
  locales?: AppLocale[];
  tags: boolean;
  tagsOnly: boolean;
  forceTags: boolean;
  forceEmbeddings: boolean;
  syncEmbeddings: boolean;
  embeddingsOnly: boolean;
  dryRun: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  let limit: number = PLACE_ENRICHMENT_CONFIG.DEFAULT_BATCH_SIZE;
  let areaId: number | undefined;
  let locales: AppLocale[] | undefined;
  let tags = false;
  let tagsOnly = false;
  let forceTags = false;
  let forceEmbeddings = false;
  let syncEmbeddings = false;
  let embeddingsOnly = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg === '--all') {
      limit = 10_000;
    } else if (arg === '--tags') {
      tags = true;
    } else if (arg === '--tags-only') {
      tags = true;
      tagsOnly = true;
    } else if (arg === '--force-tags') {
      forceTags = true;
    } else if (arg === '--force-embeddings') {
      forceEmbeddings = true;
      syncEmbeddings = true;
    } else if (arg === '--with-embeddings') {
      syncEmbeddings = true;
    } else if (arg === '--embeddings-only') {
      embeddingsOnly = true;
      syncEmbeddings = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--limit=')) {
      const parsed = Number(arg.slice('--limit='.length));
      if (Number.isInteger(parsed) && parsed > 0) limit = parsed;
    } else if (arg.startsWith('--area=')) {
      const parsed = Number(arg.slice('--area='.length));
      if (Number.isInteger(parsed) && parsed > 0) areaId = parsed;
    } else if (arg.startsWith('--locales=')) {
      const list = arg
        .slice('--locales='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is AppLocale => isSupportedLocale(s));
      if (list.length > 0) locales = list;
    }
  }

  return {
    limit,
    areaId,
    locales,
    tags,
    tagsOnly,
    forceTags,
    forceEmbeddings,
    syncEmbeddings,
    embeddingsOnly,
    dryRun,
  };
}

async function bootstrap() {
  const args = parseCliArgs(process.argv.slice(2));
  console.log('====================================================');
  console.log('  TRIPGENIE: MULTILINGUAL PLACE & TAG ENRICHMENT');
  console.log('  Options:', JSON.stringify(args));
  console.log('====================================================');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const enrichmentService = app.get(PlaceEnrichmentService);

    if (!args.embeddingsOnly && !args.tagsOnly) {
      const result = await enrichmentService.enrichMissingTranslations({
        limit: args.limit,
        areaId: args.areaId,
        locales: args.locales,
        dryRun: args.dryRun,
        syncEmbeddings: false,
        onBatchProgress: ({
          batchIndex,
          totalBatches,
          batchEnriched,
          batchFailed,
          totalEnriched,
        }) => {
          console.log(
            `[Translations ${batchIndex}/${totalBatches}] enriched=${batchEnriched} failed=${batchFailed} (cumulative=${totalEnriched})`,
          );
        },
      });

      console.log('\n--- TRANSLATION SUMMARY ---');
      console.log(
        JSON.stringify(
          {
            processed: result.processed,
            enriched: result.enriched,
            skipped: result.skipped,
            failed: result.failed,
          },
          null,
          2,
        ),
      );
    }

    if (!args.embeddingsOnly && args.tags) {
      const tagResult = await enrichmentService.enrichMissingTags({
        limit: args.limit,
        areaId: args.areaId,
        force: args.forceTags,
        dryRun: args.dryRun,
        syncEmbeddings: args.syncEmbeddings,
        onBatchProgress: ({
          batchIndex,
          totalBatches,
          batchEnriched,
          batchFailed,
          totalEnriched,
        }) => {
          console.log(
            `[Tags ${batchIndex}/${totalBatches}] enriched=${batchEnriched} failed=${batchFailed} (cumulative=${totalEnriched})`,
          );
        },
      });

      console.log('\n--- TAG ENRICHMENT SUMMARY ---');
      console.log(
        JSON.stringify(
          {
            processed: tagResult.processed,
            enriched: tagResult.enriched,
            skipped: tagResult.skipped,
            failed: tagResult.failed,
            ...(tagResult.embeddings ? { embeddings: tagResult.embeddings } : {}),
            ...(args.dryRun && tagResult.samples
              ? { samples: tagResult.samples.slice(0, 5) }
              : {}),
          },
          null,
          2,
        ),
      );
    }

    if ((args.syncEmbeddings || args.embeddingsOnly) && !args.dryRun) {
      const placesService = app.get(PlacesService);
      let chunkIndex = 0;
      let totalEmbProcessed = 0;
      let totalEmbSucceeded = 0;
      let totalEmbFailed = 0;

      if (args.forceEmbeddings) {
        const res = await placesService.syncEmbeddings({
          limit: args.limit,
          areaId: args.areaId,
          force: true,
        });
        totalEmbProcessed = res.processed;
        totalEmbSucceeded = res.succeeded;
        totalEmbFailed = res.failed;
        console.log(
          `[Force Embeddings] processed=${res.processed} succeeded=${res.succeeded} failed=${res.failed}`,
        );
      } else {
        while (true) {
          chunkIndex++;
          const chunk = await placesService.syncEmbeddings({
            limit: PLACE_ENRICHMENT_CONFIG.EMBEDDING_CHUNK_SIZE,
            areaId: args.areaId,
          });
          if (chunk.processed === 0) break;

          totalEmbProcessed += chunk.processed;
          totalEmbSucceeded += chunk.succeeded;
          totalEmbFailed += chunk.failed;
          console.log(
            `[Embeddings chunk ${chunkIndex}] processed=${chunk.processed} succeeded=${chunk.succeeded} failed=${chunk.failed} (cumulative=${totalEmbSucceeded})`,
          );

          if (chunk.succeeded === 0) {
            console.warn(
              'Stopping embedding sync early because 0 rows succeeded in the latest chunk.',
            );
            break;
          }
        }
      }

      console.log('\n--- EMBEDDINGS SUMMARY ---');
      console.log(
        JSON.stringify(
          {
            processed: totalEmbProcessed,
            succeeded: totalEmbSucceeded,
            failed: totalEmbFailed,
          },
          null,
          2,
        ),
      );
    }
  } catch (err) {
    console.error('Place enrichment failed:', err);
    process.exitCode = 1;
  } finally {
    await app.close();
    process.exit(process.exitCode ?? 0);
  }
}

bootstrap();
