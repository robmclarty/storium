import { describe, it, expect, beforeAll } from 'vitest'
import { storium, type StoriumConfig } from 'storium'
import pg from 'pg'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import Database from 'better-sqlite3'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { ConfigError } from '../errors'
import { defineStore } from '../store/define'

describe('connect', () => {
  /* QA-10004 */ it('[QA-10004] returns a StoriumInstance with all expected properties', () => {
    const db = storium.connect({ dialect: 'memory' })
    expect(db).toHaveProperty('drizzle')
    expect(db).toHaveProperty('zod')
    expect(db).toHaveProperty('dialect', 'memory')
    expect(typeof db.defineStore).toBe('function')
    expect(typeof db.register).toBe('function')
    expect(typeof db.transaction).toBe('function')
    expect(typeof db.disconnect).toBe('function')
  })

  /* QA-10005 */ it('[QA-10005] throws ConfigError when dialect is missing', () => {
    expect(() => storium.connect({} as any)).toThrow(ConfigError)
  })

  /* QA-10006 */ it('[QA-10006] throws ConfigError for unknown dialect', () => {
    expect(() => storium.connect({ dialect: 'oracle' as any })).toThrow(ConfigError)
  })
})

describe('fromDrizzle', () => {
  /* QA-10007 */ it('[QA-10007] auto-detects sqlite dialect from a better-sqlite3 Drizzle instance', () => {
    const sqlite = new Database(':memory:')
    const drizzleDb = drizzle(sqlite)
    const db = storium.fromDrizzle(drizzleDb)

    expect(db.dialect).toBe('sqlite')
    expect(db.drizzle).toBe(drizzleDb)
    sqlite.close()
  })

  /* QA-10008 */ it('[QA-10008] throws ConfigError for invalid Drizzle instance', () => {
    expect(() => storium.fromDrizzle({})).toThrow(ConfigError)
    expect(() => storium.fromDrizzle(null)).toThrow(ConfigError)
  })

  /* QA-10009 */ it('[QA-10009] uses explicit dialect when provided, bypassing inference', () => {
    const sqlite = new Database(':memory:')
    const drizzleDb = drizzle(sqlite)

    const db = storium.fromDrizzle(drizzleDb, { dialect: 'sqlite' })
    expect(db.dialect).toBe('sqlite')

    sqlite.close()
  })

  /* QA-10010 */ it('[QA-10010] accepts assertions option', () => {
    const sqlite = new Database(':memory:')
    const drizzleDb = drizzle(sqlite)
    const db = storium.fromDrizzle(drizzleDb, {
      assertions: { is_slug: (v) => typeof v === 'string' },
    })

    expect(db.dialect).toBe('sqlite')
    sqlite.close()
  })
})

describe('register', () => {
  /* QA-10011 */ it('[QA-10011] materializes StoreDefinitions into live stores', () => {
    const db = storium.connect({ dialect: 'memory' })

    const itemsTable = sqliteTable('items', {
      id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
      label: text('label').notNull(),
    })

    const itemStore = defineStore(itemsTable, {
      columns: { label: { required: true } },
    })
    const { items } = db.register({ items: itemStore })

    expect(typeof items.create).toBe('function')
    expect(typeof items.findById).toBe('function')
    expect(items.schemas).toBeDefined()
  })

  /* QA-10012 */ it('[QA-10012] throws ConfigError for non-StoreDefinition values', () => {
    const db = storium.connect({ dialect: 'memory' })
    expect(() => db.register({ bad: {} as any })).toThrow(ConfigError)
  })
})

describe('db.defineStore (simple path)', () => {
  /* QA-10013 */ it('[QA-10013] creates a live store from a Drizzle table', () => {
    const db = storium.connect({ dialect: 'memory' })

    const widgetsTable = sqliteTable('widgets', {
      id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
      name: text('name').notNull(),
    })

    const widgets = db.defineStore(widgetsTable, {
      columns: { name: { required: true } },
    })

    expect(typeof widgets.create).toBe('function')
    expect(typeof widgets.findById).toBe('function')
  })

  /* QA-10014 */ it('[QA-10014] throws ConfigError for non-table values', () => {
    const db = storium.connect({ dialect: 'memory' })
    expect(() => db.defineStore({} as any)).toThrow()
  })
})

describe('transaction', () => {
  let db: any
  let items: any

  beforeAll(() => {
    db = storium.connect({ dialect: 'memory' })

    const itemsTable = sqliteTable('tx_items', {
      id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
      label: text('label').notNull(),
    })

    db.drizzle.run(sql`
      CREATE TABLE IF NOT EXISTS tx_items (id TEXT PRIMARY KEY, label TEXT NOT NULL)
    `)

    items = db.defineStore(itemsTable, {
      columns: { label: { required: true } },
    })
  })

  /* QA-10015 */ it('[QA-10015] commits on success', async () => {
    const result = await db.transaction(async (tx: any) => {
      const a = await items.create({ label: 'A' }, { tx })
      const b = await items.create({ label: 'B' }, { tx })
      return [a, b]
    })

    expect(result).toHaveLength(2)
    const found = await items.findById(result[0].id)
    expect(found).not.toBeNull()
  })

  /* QA-10016 */ it('[QA-10016] rolls back on error', async () => {
    let createdId: string | undefined

    try {
      await db.transaction(async (tx: any) => {
        const item = await items.create({ label: 'Rollback' }, { tx })
        createdId = item.id
        throw new Error('intentional')
      })
    } catch {
      // expected
    }

    if (createdId) {
      const found = await items.findById(createdId)
      expect(found).toBeNull()
    }
  })

  /* QA-10415 */ it('[QA-10415] accepts an isolationLevel and ignores it on SQLite/memory (no-op, still commits)', async () => {
    // SQLite is inherently serializable, so the option is a no-op here; the
    // transaction must still commit normally. (PG/MySQL plumbing is covered by
    // the integration suite.)
    const result = await db.transaction(
      async (tx: any) => items.create({ label: 'Isolated' }, { tx }),
      { isolationLevel: 'serializable' }
    )

    const found = await items.findById(result.id)
    expect(found).not.toBeNull()
    expect(found.label).toBe('Isolated')
  })
})

describe('driverOptions', () => {
  // pg.Pool and mysql2.createPool both defer connecting until first use, so a
  // config-level assertion needs no database: construct, inspect what the driver
  // stored, disconnect. `db.drizzle.$client` is the pool drizzle was handed; its
  // `options` (pg-pool) and `pool.config` (mysql2) are stable internals rather
  // than public types, hence the reads through `unknown`. Port 1 is never
  // dialed.
  const PG_URL = 'postgresql://storium:storium@127.0.0.1:1/storium'
  const MYSQL_URL = 'mysql://storium:storium@127.0.0.1:1/storium'

  const pgOptions = (db: { drizzle: unknown }) =>
    (db.drizzle as { $client: { options: Record<string, unknown> } }).$client.options

  const mysqlPoolConfig = (db: { drizzle: unknown }) =>
    (db.drizzle as {
      $client: { pool: { config: { connectionConfig: Record<string, unknown>; waitForConnections: boolean } } }
    }).$client.pool.config

  /* QA-10417 */ it('[QA-10417] pg: spreads driverOptions into pg.Pool alongside the URL', async () => {
    const db = storium.connect({
      dialect: 'postgresql',
      url: PG_URL,
      driverOptions: { ssl: { rejectUnauthorized: false }, application_name: 'storium-test' },
    })
    const options = pgOptions(db)
    expect(options.connectionString).toBe(PG_URL)
    expect(options.ssl).toEqual({ rejectUnauthorized: false })
    expect(options.application_name).toBe('storium-test')
    await db.disconnect()
  })

  /* QA-10418 */ it('[QA-10418] pg: pool.min / pool.max win over the same keys in driverOptions', async () => {
    const db = storium.connect({
      dialect: 'postgresql',
      url: PG_URL,
      pool: { min: 1, max: 3 },
      driverOptions: { min: 50, max: 99 },
    })
    expect(pgOptions(db).min).toBe(1)
    expect(pgOptions(db).max).toBe(3)
    await db.disconnect()
  })

  /* QA-10419 */ it('[QA-10419] pg: a max from driverOptions survives when pool is not given', async () => {
    // Guards the conditional spread: the old code passed `max: undefined`
    // explicitly, which would have overwritten this 7 and let pg-pool fall back
    // to its default of 10.
    const db = storium.connect({ dialect: 'postgresql', url: PG_URL, driverOptions: { max: 7 } })
    expect(pgOptions(db).max).toBe(7)
    await db.disconnect()
  })

  /* QA-10420 */ it('[QA-10420] pg: rejects driverOptions.connectionString and URL components with ConfigError', () => {
    expect(() => storium.connect({
      dialect: 'postgresql',
      url: PG_URL,
      driverOptions: { connectionString: 'postgresql://elsewhere/other' },
    })).toThrow(ConfigError)
    expect(() => storium.connect({
      dialect: 'postgresql',
      url: PG_URL,
      driverOptions: { database: 'other' },
    })).toThrow(ConfigError)
  })

  /* QA-10421 */ it('[QA-10421] mysql: spreads driverOptions into mysql2.createPool alongside the URL', async () => {
    const db = storium.connect({
      dialect: 'mysql',
      url: MYSQL_URL,
      driverOptions: { ssl: { rejectUnauthorized: false }, waitForConnections: false },
    })
    const config = mysqlPoolConfig(db)
    expect(config.connectionConfig.ssl).toEqual({ rejectUnauthorized: false })
    expect(config.connectionConfig.host).toBe('127.0.0.1')
    expect(config.connectionConfig.database).toBe('storium')
    expect(config.waitForConnections).toBe(false)
    await db.disconnect()
  })

  /* QA-10422 */ it('[QA-10422] mysql: rejects driverOptions.uri and URL components with ConfigError', () => {
    expect(() => storium.connect({
      dialect: 'mysql',
      url: MYSQL_URL,
      driverOptions: { uri: 'mysql://elsewhere/other' },
    })).toThrow(ConfigError)
    // The case that motivates reserving components: mysql2 lets a discrete
    // `host` win over the one parsed from `uri`, so this would otherwise connect
    // somewhere other than the database the config names.
    expect(() => storium.connect({
      dialect: 'mysql',
      url: MYSQL_URL,
      driverOptions: { host: 'elsewhere' },
    })).toThrow(ConfigError)
  })

  /* QA-10423 */ it('[QA-10423] sqlite/memory: passes driverOptions to better-sqlite3', async () => {
    const statements: string[] = []
    const db = storium.connect({
      dialect: 'memory',
      driverOptions: { verbose: (statement: string) => { statements.push(statement) } },
    })
    db.drizzle.run(sql`SELECT 1`)
    expect(statements.some((statement) => statement.includes('SELECT 1'))).toBe(true)
    await db.disconnect()
  })

  /* QA-10424 */ it('[QA-10424] omitting driverOptions leaves the pool exactly as before', async () => {
    const db = storium.connect({ dialect: 'postgresql', url: PG_URL, pool: { max: 4 } })
    const options = pgOptions(db)
    expect(options.connectionString).toBe(PG_URL)
    expect(options.max).toBe(4)
    expect(options.ssl).toBeUndefined()
    await db.disconnect()
  })
})

describe('password function', () => {
  // A function `password` is postgresql-only (D1): pg resolves it once per
  // connection, every other driver takes a static string. The refusal is a
  // synchronous ConfigError at connect(), thrown before any driver loads or any
  // pool opens, so these configs never dial. The union `StoriumConfig` shape is
  // what D12's conditional type lets through at compile time (a literal non-pg
  // dialect is refused by the type instead), which is why the runtime guard has
  // to stay load-bearing for exactly this shape.
  /* QA-10425 */ it('[QA-10425] mysql: a function password throws ConfigError synchronously, naming postgresql', () => {
    const config: StoriumConfig = {
      dialect: 'mysql',
      url: 'mysql://storium@127.0.0.1:1/storium',
      password: async () => 'token',
    }
    expect(() => storium.connect(config)).toThrow(ConfigError)
    expect(() => storium.connect(config)).toThrow(/postgresql/)
  })

  /* QA-10426 */ it('[QA-10426] memory: a function password throws ConfigError synchronously', () => {
    const config: StoriumConfig = {
      dialect: 'memory',
      password: async () => 'token',
    }
    expect(() => storium.connect(config)).toThrow(ConfigError)
  })

  // On the function branch the pg pool is built from discrete components with no
  // connectionString (D2), so pg never merges a parsed DSN over the explicit
  // config and the function survives. pg.Pool stores its constructor options on
  // `$client.options` and defers connecting until first use, so these configs
  // never dial — the ports are never reached. (A local `pgOptions` keeps the
  // frozen `driverOptions` block untouched, C4.)
  const pgOptions = (db: { drizzle: unknown }) =>
    (db.drizzle as { $client: { options: Record<string, unknown> } }).$client.options

  /* QA-10427 */ it('[QA-10427] pg: components + a function build a component pool — no connectionString, password by reference', async () => {
    const fn = async () => 'token'
    const db = storium.connect({
      dialect: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      user: 'app',
      database: 'appdb',
      password: fn,
    })
    const options = pgOptions(db)
    expect(options.connectionString).toBeUndefined()
    expect(options.host).toBe('127.0.0.1')
    expect(options.port).toBe(5432)
    expect(options.user).toBe('app')
    expect(options.database).toBe('appdb')
    expect(options.password).toBe(fn)
    await db.disconnect()
  })

  /* QA-10428 */ it('[QA-10428] pg: a url with an encoded user and explicit port is parsed into decoded components, function survives', async () => {
    const fn = async () => 'token'
    const db = storium.connect({
      dialect: 'postgresql',
      url: 'postgresql://app%40corp@127.0.0.1:5432/appdb',
      password: fn,
    })
    const options = pgOptions(db)
    expect(options.connectionString).toBeUndefined()
    expect(options.host).toBe('127.0.0.1')
    expect(options.port).toBe(5432)
    expect(options.user).toBe('app@corp')
    expect(options.database).toBe('appdb')
    expect(options.password).toBe(fn)
    await db.disconnect()
  })

  /* QA-10429 */ it('[QA-10429] pg: a url without a port passes no port (D9) and unbrackets an IPv6 host', async () => {
    const fn = async () => 'token'
    const db = storium.connect({
      dialect: 'postgresql',
      url: 'postgresql://app@[::1]/appdb',
      password: fn,
    })
    const options = pgOptions(db)
    expect(options.port).toBeUndefined()
    expect(options.host).toBe('::1')
    expect(options.database).toBe('appdb')
    expect(options.password).toBe(fn)
    await db.disconnect()
  })

  /* QA-10430 */ it('[QA-10430] pg: the function branch keeps driverOptions.ssl and lets pool.min/max win over driverOptions', async () => {
    const fn = async () => 'token'
    const db = storium.connect({
      dialect: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      user: 'app',
      database: 'appdb',
      password: fn,
      pool: { min: 1, max: 3 },
      driverOptions: { ssl: { rejectUnauthorized: false }, min: 50, max: 99 },
    })
    const options = pgOptions(db)
    expect(options.ssl).toEqual({ rejectUnauthorized: false })
    expect(options.min).toBe(1)
    expect(options.max).toBe(3)
    expect(options.password).toBe(fn)
    await db.disconnect()
  })

  /* QA-10433 */ it('[QA-10433] pg: a string password with components still yields a connectionString and no options.password (D6)', async () => {
    const db = storium.connect({
      dialect: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      user: 'app',
      database: 'appdb',
      password: 's3cr3t/@',
    })
    const options = pgOptions(db)
    expect(options.connectionString).toBe('postgresql://app:s3cr3t%2F%40@127.0.0.1:5432/appdb')
    expect(options.password).toBeUndefined()
    await db.disconnect()
  })

  // The component branch cannot carry a second password source or the DSN's
  // query parameters, so a `url` supplying either beside a function is an
  // ambiguity refused synchronously at connect() (D4). These configs never dial.
  /* QA-10431 */ it('[QA-10431] pg: a url carrying a password beside a function throws ConfigError naming both sources', () => {
    const config: StoriumConfig = {
      dialect: 'postgresql',
      url: 'postgresql://app:secret@127.0.0.1:5432/appdb',
      password: async () => 'token',
    }
    expect(() => storium.connect(config)).toThrow(ConfigError)
    expect(() => storium.connect(config)).toThrow(/`url` already carries a password/)
  })

  /* QA-10432 */ it('[QA-10432] pg: a url with a query string beside a function throws ConfigError naming the params and driverOptions', () => {
    const config: StoriumConfig = {
      dialect: 'postgresql',
      url: 'postgresql://app@127.0.0.1:5432/appdb?sslmode=require',
      password: async () => 'token',
    }
    expect(() => storium.connect(config)).toThrow(ConfigError)
    expect(() => storium.connect(config)).toThrow(/sslmode/)
    expect(() => storium.connect(config)).toThrow(/driverOptions/)
  })

  // A pg client works out where it would dial when it's constructed, and only connect() dials.
  const target = (db: { drizzle: unknown }) => {
    const { host, port, user, database } = new pg.Client(pgOptions(db))
    return { host, port, user, database }
  }

  // A gap in a `url` is no ambiguity, so it's left to pg (#8).
  /* QA-10439 */ it('[QA-10439] pg: a url naming no database or host beside a function dials where it does beside a string', async () => {
    const fn = async () => 'token'
    for (const url of [
      'postgres://u@db.example',
      'postgres://u@/appdb',
      'postgresql:///appdb',
      'postgres://',
      'postgres://u@-/appdb', // names a host, however odd
    ]) {
      const withString = storium.connect({ dialect: 'postgresql', url })
      const withFunction = storium.connect({ dialect: 'postgresql', url, password: fn })
      expect(pgOptions(withFunction).password).toBe(fn)
      expect(target(withFunction)).toEqual(target(withString))
      await Promise.all([withString.disconnect(), withFunction.disconnect()])
    }
  })

  /* QA-10440 */ it('[QA-10440] pg: an unparsable url beside a function throws a ConfigError that names url and never quotes it', () => {
    for (const url of [
      'not-a-url',
      'postgres://u@', // what an empty host variable leaves, and pg can't read it either
      'postgres://u:secret@db.example:port/appdb',
      'postgres://u@db.example/100%', // parses, but doesn't decode
      'db.example:5432/appdb', // these two parse with no host, so pg would dial its local default
      'socket:///run/postgresql',
    ]) {
      let thrown: unknown
      try {
        storium.connect({ dialect: 'postgresql', url, password: async () => 'token' })
      } catch (error) {
        thrown = error
      }
      expect(thrown, url).toBeInstanceOf(ConfigError)
      expect((thrown as Error).message).toMatch(/^`url` could not be parsed/)
      expect((thrown as Error).message).not.toMatch(/secret|db\.example/)
      expect((thrown as Error).cause).toBeUndefined()
    }
  })

  // Beside a function pg gets the parts of a URL, and beside a string the whole. The parts must
  // never take a credential where the whole wouldn't go. IPv6 isn't here, because pg looks the
  // address up with its brackets on and fails (QA-10429).
  /* QA-10441 */ it('[QA-10441] pg: a url of any shape beside a function is refused, or dials where it does beside a string', async () => {
    const urls = [
      ['', 'postgres:/', 'postgres://', 'socket://', 'mysql://'],
      ['', '@', 'u@'],
      ['', '-', 'db.example', 'db%2Eexample', '%2Frun%2Fpostgresql'],
      ['', ':0', ':6432'],
      ['', '/', '/appdb', '#x'],
    ].reduce((heads, tails) => heads.flatMap((head) => tails.map((tail) => head + tail)), [''])
    const dials = async (config: StoriumConfig) => {
      try {
        const db = storium.connect(config)
        await db.disconnect()
        return target(db)
      } catch (error) {
        return error
      }
    }
    const accepted: string[] = []
    for (const url of urls) {
      const withFunction = await dials({ dialect: 'postgresql', url, password: async () => 'token' })
      if (withFunction instanceof ConfigError) continue
      expect(withFunction, url).not.toBeInstanceOf(Error)
      expect(withFunction, url).toEqual(await dials({ dialect: 'postgresql', url }))
      accepted.push(url)
    }
    expect(accepted).toEqual(expect.arrayContaining([
      'postgres://u@/appdb',
      'postgres://u@db%2Eexample:6432/appdb',
      'postgres://u@%2Frun%2Fpostgresql/appdb',
    ]))
  })

  /* QA-10436 */ it('[QA-10436] pg: driverOptions.password throws ConfigError pointing at the top-level password key (D13)', () => {
    const config: StoriumConfig = {
      dialect: 'postgresql',
      url: 'postgresql://app@127.0.0.1:5432/appdb',
      driverOptions: { password: 'x' },
    }
    expect(() => storium.connect(config)).toThrow(ConfigError)
    expect(() => storium.connect(config)).toThrow(/Set `password` on the config itself/)
  })
})

describe('disconnect', () => {
  /* QA-10017 */ it('[QA-10017] is idempotent', async () => {
    const db = storium.connect({ dialect: 'memory' })
    await db.disconnect()
    await db.disconnect() // should not throw
  })
})

describe('assertions integration', () => {
  /* QA-10018 */ it('[QA-10018] passes assertions through to store validation', async () => {
    const db = storium.connect({
      dialect: 'memory',
      assertions: {
        is_slug: (v) => typeof v === 'string' && /^[a-z0-9-]+$/.test(v),
      },
    })

    const slugsTable = sqliteTable('slugs', {
      id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
      slug: text('slug').notNull(),
    })

    db.drizzle.run(sql`
      CREATE TABLE IF NOT EXISTS slugs (id TEXT PRIMARY KEY, slug TEXT NOT NULL)
    `)

    const slugs = db.defineStore(slugsTable, {
      columns: {
        slug: {
          required: true,
          validate: (v, test) => { test(v, 'is_slug', 'Invalid slug') },
        },
      },
    })

    const good = await slugs.create({ slug: 'valid-slug' })
    expect(good.slug).toBe('valid-slug')

    await expect(slugs.create({ slug: 'INVALID SLUG' })).rejects.toThrow()
  })
})

describe('logger', () => {
  /* QA-10412 */ it('[QA-10412] routes the defineStore re-config warning to a custom logger (not console)', () => {
    const warnings: string[] = []
    const logger = {
      log: () => {},
      warn: (msg: string) => { warnings.push(msg) },
      error: () => {},
    }

    const db = storium.connect({ dialect: 'memory', logger })
    expect(db.logger).toBe(logger)

    const t = sqliteTable('logger_users', {
      id: text('id').primaryKey(),
      name: text('name'),
    })

    db.defineStore(t)                                          // attaches metadata
    db.defineStore(t, { columns: { name: { required: true } } }) // re-config → warn

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('already has storium metadata')
  })

  /* QA-10414 */ it('[QA-10414] defaults the instance logger to console when none is configured', () => {
    const db = storium.connect({ dialect: 'memory' })
    expect(db.logger).toBe(console)
  })
})
