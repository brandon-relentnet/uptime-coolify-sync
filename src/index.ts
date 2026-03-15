import 'dotenv/config'
import { CoolifyClient } from './coolify.js'
import { UptimeKumaClient } from './uptimeKuma.js'
import { runSync } from './sync.js'
import type { Config, SyncResult } from './types.js'

function loadConfig(): Config {
  const coolifyUrl = process.env.COOLIFY_URL
  const coolifyApiKey = process.env.COOLIFY_API_KEY
  const uptimeKumaUrl = process.env.UPTIME_KUMA_URL
  const uptimeKumaUsername = process.env.UPTIME_KUMA_USERNAME
  const uptimeKumaPassword = process.env.UPTIME_KUMA_PASSWORD

  const missing: string[] = []
  if (!coolifyUrl) missing.push('COOLIFY_URL')
  if (!coolifyApiKey) missing.push('COOLIFY_API_KEY')
  if (!uptimeKumaUrl) missing.push('UPTIME_KUMA_URL')
  if (!uptimeKumaUsername) missing.push('UPTIME_KUMA_USERNAME')
  if (!uptimeKumaPassword) missing.push('UPTIME_KUMA_PASSWORD')

  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(', ')}`)
    console.error('Copy .env.example to .env and fill in your credentials.')
    process.exit(1)
  }

  const dryRun = process.argv.includes('--dry')

  return {
    coolify: { url: coolifyUrl!, apiKey: coolifyApiKey! },
    uptimeKuma: { url: uptimeKumaUrl!, username: uptimeKumaUsername!, password: uptimeKumaPassword! },
    dryRun,
  }
}

function printSummary(result: SyncResult, dryRun: boolean): void {
  const prefix = dryRun ? '[DRY RUN] ' : ''
  console.log('\n' + '='.repeat(50))
  console.log(`${prefix}Sync Summary`)
  console.log('='.repeat(50))
  console.log(`  Created:  ${result.created}`)
  console.log(`  Skipped:  ${result.skipped} (already existed)`)
  console.log(`  Deleted:  ${result.deleted} (stale)`)
  if (result.errors > 0) {
    console.log(`  Errors:   ${result.errors}`)
  }
  console.log('='.repeat(50))
}

async function main(): Promise<void> {
  console.log('Coolify -> Uptime Kuma Sync')
  console.log('==========================\n')

  const config = loadConfig()

  if (config.dryRun) {
    console.log('*** DRY RUN MODE — no changes will be made ***\n')
  }

  const coolify = new CoolifyClient(config.coolify.url, config.coolify.apiKey)
  const kuma = new UptimeKumaClient(config.uptimeKuma.url, config.uptimeKuma.username, config.uptimeKuma.password)

  try {
    // Connect to Uptime Kuma
    console.log(`Connecting to Uptime Kuma at ${config.uptimeKuma.url}...`)
    await kuma.connect()
    console.log('Connected and authenticated.\n')

    // Run the sync
    const result = await runSync(coolify, kuma, config.dryRun)

    // Print summary
    printSummary(result, config.dryRun)

    if (config.dryRun && result.created > 0) {
      console.log('\nRun without --dry to apply these changes:')
      console.log('  npx tsx src/index.ts')
    }
  } catch (err) {
    console.error('\nFatal error:', (err as Error).message)
    process.exit(1)
  } finally {
    kuma.disconnect()
  }
}

main()
