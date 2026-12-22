/** Un seul envoi à la fois : des appels parallèles pourraient arriver dans le désordre. */
export class InputQueue {
  private waiting = ""
  private sending = false
  private readonly deliver: (data: string) => Promise<unknown>

  constructor(deliver: (data: string) => Promise<unknown>) {
    this.deliver = deliver
  }

  push(data: string) {
    this.waiting += data
    if (!this.sending) void this.drain()
  }

  private async drain() {
    this.sending = true
    while (this.waiting) {
      const data = this.waiting
      this.waiting = ""
      await this.deliver(data).catch(() => {})
    }
    this.sending = false
  }
}
