import type Database from 'better-sqlite3-multiple-ciphers';

type Db = Database.Database;
type Native = Database.Statement<unknown[], unknown>;
type Mode = 'flat' | 'pluck' | 'raw' | 'expand';

const POOL_MAX = 1000;

class StatementPool {
  readonly #byMode: Record<Mode, Map<string, Native>> = { flat: new Map(), pluck: new Map(), raw: new Map(), expand: new Map() };
  readonly #compile: (sql: string) => Native;

  constructor(compile: (sql: string) => Native) {
    this.#compile = compile;
  }

  shared(sql: string, mode: Mode): Native {
    const pool = this.#byMode[mode];
    let s = pool.get(sql);
    if (!s) {
      if (pool.size >= POOL_MAX) pool.clear();
      s = this.fresh(sql, mode);
      pool.set(sql, s);
    }
    return s;
  }

  fresh(sql: string, mode: Mode): Native {
    const s = this.#compile(sql);
    if (mode !== 'flat') s[mode](true);
    return s;
  }
}

/**
 * db.prepare가 돌려주는 문. 같은 SQL의 컴파일된 문을 여럿이 나눠 쓰되, pluck·raw·expand는 문마다 따로 기억해
 * 실행할 때 그 모양의 공유 문을 고른다. bind·safeIntegers·iterate처럼 문에 붙는 상태를 쓰면 그때부터 혼자 쓰는 문으로 바꾼다.
 */
class PooledStatement implements Native {
  readonly database: Db;
  readonly source: string;
  readonly reader: boolean;
  readonly readonly: boolean;
  readonly #pool: StatementPool;
  #mode: Mode = 'flat';
  #own: Native | null = null;

  constructor(database: Db, source: string, pool: StatementPool) {
    this.database = database;
    this.source = source;
    this.#pool = pool;
    const s = pool.shared(source, 'flat');
    this.reader = s.reader;
    this.readonly = s.readonly;
  }

  get busy(): boolean {
    return this.#own?.busy ?? false;
  }

  run(...params: unknown[]): Database.RunResult {
    return this.#target().run(...params);
  }

  get(...params: unknown[]): unknown {
    return this.#target().get(...params);
  }

  all(...params: unknown[]): unknown[] {
    return this.#target().all(...params);
  }

  iterate(...params: unknown[]): IterableIterator<unknown> {
    return this.#owned().iterate(...params);
  }

  bind(...params: unknown[]): this {
    this.#owned().bind(...params);
    return this;
  }

  safeIntegers(toggleState?: boolean): this {
    if (toggleState === undefined) this.#owned().safeIntegers();
    else this.#owned().safeIntegers(toggleState);
    return this;
  }

  columns(): ReturnType<Native['columns']> {
    return this.#target().columns();
  }

  pluck(toggleState = true): this {
    return this.#toggle('pluck', toggleState);
  }

  expand(toggleState = true): this {
    return this.#toggle('expand', toggleState);
  }

  raw(toggleState = true): this {
    return this.#toggle('raw', toggleState);
  }

  #toggle(mode: Exclude<Mode, 'flat'>, use: boolean): this {
    if (this.#own) this.#own[mode](use);
    else if (!this.reader) throw new TypeError(`The ${mode}() method is only for statements that return data`);
    this.#mode = use ? mode : this.#mode === mode ? 'flat' : this.#mode;
    return this;
  }

  #target(): Native {
    return this.#own ?? this.#pool.shared(this.source, this.#mode);
  }

  #owned(): Native {
    return (this.#own ??= this.#pool.fresh(this.source, this.#mode));
  }
}

/** 이 연결의 db.prepare가 같은 SQL을 다시 컴파일하지 않게 한다. 돌려받는 문의 동작은 better-sqlite3 문과 같다. */
export function poolStatements(db: Db): void {
  const pool = new StatementPool(db.prepare.bind(db) as (sql: string) => Native);
  db.prepare = ((sql: string) => new PooledStatement(db, sql, pool)) as Db['prepare'];
}
