/** Cuántas veces puede pasar algo por clave (una IP, una conexión) en un rato. */
export class Limiter {
  private readonly hits = new Map<string, { count: number; until: number }>()
  private readonly max: number
  private readonly windowMs: number

  constructor(max: number, windowMs: number) {
    this.max = max
    this.windowMs = windowMs
  }

  /** Apunta una vez más. False si se ha pasado. */
  hit(key: string, now: number): boolean {
    const entry = this.hits.get(key)
    if (!entry || now >= entry.until) {
      this.hits.set(key, { count: 1, until: now + this.windowMs })
      return true
    }
    entry.count++
    return entry.count <= this.max
  }

  blocked(key: string, now: number): boolean {
    const entry = this.hits.get(key)
    return !!entry && now < entry.until && entry.count >= this.max
  }

  /** Olvida lo caducado, para que la lista no crezca. */
  sweep(now: number): void {
    for (const [key, entry] of this.hits) if (now >= entry.until) this.hits.delete(key)
  }
}
