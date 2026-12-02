// Demo backend for the landing checkout. Everything here is pretend: a
// signed-in buyer, the group check, Robux Send's daily and monthly room, and
// a payment that "lands" in a few seconds. It exists so the flow can be
// designed and reviewed before the real systems are switched on; store.ts
// only uses it on localhost or in a VITE_CHECKOUT_DEMO=1 build.

import type { Access, MethodId, Order, Package } from './store.svelte';

export type Scenario = 'new' | 'joined' | 'regular' | 'send-used' | 'check-fails' | 'pay-fails';

export const SCENARIOS: { id: Scenario; label: string }[] = [
  { id: 'new', label: 'Шинэ хэрэглэгч' },
  { id: 'joined', label: 'Группд нэгдсэн (9 хоног)' },
  { id: 'regular', label: 'Байнгын хэрэглэгч' },
  { id: 'send-used', label: 'Robux Send хязгаар бараг дүүрсэн' },
  { id: 'check-fails', label: 'Алдаа: аккаунт шалгаж чадсангүй' },
  { id: 'pay-fails', label: 'Алдаа: төлбөр татгалзсан' }
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Host = { order: Order | null };

class Demo {
  username = 'demo_buyer';
  scenario = $state<Scenario>('new');
  private timers: ReturnType<typeof setTimeout>[] = [];

  async access(): Promise<Access> {
    await wait(900);
    const s = this.scenario;
    if (s === 'check-fails') throw new Error('demo: check failed');
    return {
      group: {
        unlocked: s === 'regular',
        member: s === 'joined' || s === 'regular',
        daysRemaining: s === 'joined' ? 9 : s === 'regular' ? 0 : 14,
        requiredDays: 14,
        groupUrl: null,
        newUser: s === 'new' || s === 'joined',
        hasPurchase: s === 'joined',
        purchaseDaysRemaining: s === 'joined' ? 9 : 14
      },
      send: {
        available: true,
        dailyLeft: s === 'send-used' ? 100 : 500,
        monthlyLeft: s === 'send-used' ? 300 : 1000,
        dailyMax: 500,
        monthlyMax: 1000,
        friend: true
      },
      pending: { available: true, reason: '' }
    };
  }

  join() {
    if (this.scenario === 'new') this.scenario = 'joined';
  }

  order(pkg: Package, method: MethodId, amountMnt: number, bonusPercent: number): Order {
    const code = Math.random().toString(36).slice(2, 8).toUpperCase();
    return {
      id: Date.now(),
      reference: `RBX-${code}`,
      amountMnt,
      status: 'awaiting_payment',
      method,
      robux: pkg.robuxAmount + Math.floor((pkg.robuxAmount * bonusPercent) / 100),
      bonusPercent
    };
  }

  /** "Pays" and walks the order to completed. */
  pay(host: Host) {
    this.stop();
    if (this.scenario === 'pay-fails') {
      this.timers.push(
        setTimeout(() => {
          if (host.order) host.order = { ...host.order, status: 'payment_rejected', rejectionReason: 'Банк гүйлгээг цуцалсан (демо)' };
        }, 1200)
      );
      return;
    }
    const steps: [number, string][] = [
      [1200, 'payment_approved'],
      [3200, 'fulfillment_processing'],
      [host.order?.method === 'gamepass' ? 5200 : 6200, host.order?.method === 'gamepass' ? 'fulfillment_pending' : 'completed']
    ];
    for (const [at, status] of steps) {
      this.timers.push(
        setTimeout(() => {
          if (host.order) host.order = { ...host.order, status };
        }, at)
      );
    }
  }

  stop() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }
}

export const demo = new Demo();
