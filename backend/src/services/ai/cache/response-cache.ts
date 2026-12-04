export class ResponseCache<T> {
  private entries = new Map<string, { value: T; expires: number }>();
  constructor(
    private max = 100,
    private ttl = 900000,
  ) {}
  get(key: string) {
    const item = this.entries.get(key);
    if (!item) return undefined;
    if (item.expires < Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, item);
    return item.value;
  }
  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, { value, expires: Date.now() + this.ttl });
    while (this.entries.size > this.max)
      this.entries.delete(this.entries.keys().next().value!);
  }
  get size() {
    return this.entries.size;
  }
}
