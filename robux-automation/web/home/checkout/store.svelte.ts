// The landing page's checkout: amount → recharge method → pay → track, on
// one card.
//
// Two backends drive the same state. The real one calls the endpoints /app
// uses. The demo one fakes the signed-in buyer, the group check, the Robux
// Send limits and the payment, so the page can be designed and reviewed end
// to end before those systems are live. Demo runs only on localhost or in a
// build made with VITE_CHECKOUT_DEMO=1 — never on a deployed site by
// accident, because a faked "paid" screen in front of a real buyer would be
// a lie. Add ?real to a localhost URL to use the real endpoints instead.

import { request, jsonBody } from '../../../public/js/common/api.js';
import { signInHere } from '../../../public/js/storefront/oauth.js';
import { statusView, isOpen } from '../../../public/js/storefront/order-status-view.js';
import { takeIntent, rememberIntent } from '../../../public/js/storefront/topup.js';
import { demo, type Scenario } from './demo.svelte';

// `?real` on localhost switches the demo off to exercise the real endpoints.
export const DEMO =
  (import.meta.env.VITE_CHECKOUT_DEMO === '1' || ['localhost', '127.0.0.1'].includes(window.location.hostname)) &&
  !new URLSearchParams(window.location.search).has('real');

export const RETURN_PATH = '/#checkout';

/** Packages up to this size are the main grid; bigger ones fold away. */
export const MAIN_MAX = 1000;

export type Package = {
  id: number;
  robuxAmount: number;
  priceMnt: number;
  discountPercent: number;
  effectivePriceMnt: number;
};

export type LiveEvent = { name: string; bonusPercent: number; endsAt: string };

export type MethodId = 'group' | 'robux_send' | 'gamepass';

export type MethodView = {
  id: MethodId;
  title: string;
  tag: string;
  eta: string;
  detail: string;
  available: boolean;
  reason: string;
};

/** What the server (or the demo) says this buyer can use. */
export type Access = {
  group: {
    unlocked: boolean;
    member: boolean;
    daysRemaining: number;
    requiredDays: number;
    groupUrl: string | null;
    /** Closed to new accounts until their first purchase here is 14 days old. */
    newUser: boolean;
    hasPurchase: boolean;
    purchaseDaysRemaining: number;
  };
  send: { available: boolean; dailyLeft: number; monthlyLeft: number; dailyMax: number; monthlyMax: number; friend: boolean | null };
  pending: { available: boolean; reason: string };
};

export type Order = {
  id: number;
  reference: string;
  amountMnt: number;
  status: string;
  method: MethodId;
  robux: number;
  bonusPercent: number;
  rejectionReason?: string | null;
};

type OrderRow = {
  id: number;
  status: string;
  payment_reference: string;
  amount_mnt: number;
  delivery_method: string;
  price: number;
  delivered_robux?: number;
  bonus_percent?: number;
  rejection_reason?: string | null;
};

const asMethod = (value: string): MethodId => (value === 'group' || value === 'robux_send' ? value : 'gamepass');

const fromRow = (row: OrderRow): Order => ({
  id: row.id,
  reference: row.payment_reference,
  amountMnt: Number(row.amount_mnt),
  status: row.status,
  method: asMethod(row.delivery_method),
  robux: Number(row.delivered_robux || row.price),
  bonusPercent: Number(row.bonus_percent) || 0,
  rejectionReason: row.rejection_reason
});

const formatN = (n: number) => new Intl.NumberFormat('mn-MN').format(n);

class Checkout {
  readonly demo = DEMO;

  packages = $state<Package[]>([]);
  catalogue = $state<'loading' | 'ready' | 'error'>('loading');
  pricePer100 = $state(0);
  event = $state<LiveEvent | null>(null);

  selectedId = $state<number | null>(null);

  session = $state<'unknown' | 'out' | 'in'>('unknown');
  username = $state('');
  levelDiscount = $state(0);
  phone = $state<'unknown' | 'missing' | 'linked'>('unknown');

  access = $state<Access | null>(null);
  accessState = $state<'idle' | 'checking' | 'ready' | 'error'>('idle');
  method = $state<MethodId | null>(null);
  /** The buyer picked a method by hand; stop auto-picking for them. */
  methodPinned = false;

  order = $state<Order | null>(null);
  pollTimer: ReturnType<typeof setTimeout> | null = null;

  /** Set when «Төлөх» was refused because the buyer is not in our group. */
  joinPrompt = $state<{ groupUrl: string | null; error: string } | null>(null);
  /** Our Facebook page, for admin-delivered orders once paid. */
  contactUrl = $state<string | null>(null);

  selected = $derived(this.packages.find((pkg) => pkg.id === this.selectedId) ?? null);
  mainPackages = $derived(this.packages.filter((pkg) => pkg.robuxAmount <= MAIN_MAX));
  bigPackages = $derived(this.packages.filter((pkg) => pkg.robuxAmount > MAIN_MAX));

  bestValueId = $derived.by(() => {
    if (this.packages.length < 2) return null;
    const rate = (pkg: Package) => pkg.effectivePriceMnt / pkg.robuxAmount;
    const sorted = [...this.packages].sort((a, b) => rate(a) - rate(b));
    return rate(sorted[0]) < rate(sorted[1]) - 1e-9 ? sorted[0].id : null;
  });

  priceFor(pkg: Package) {
    return Math.round(pkg.effectivePriceMnt * (1 - this.levelDiscount / 100));
  }

  bonusFor(pkg: Package) {
    return this.event ? Math.floor((pkg.robuxAmount * this.event.bonusPercent) / 100) : 0;
  }

  /** The three recharge methods, as the card shows them for this amount. */
  methods = $derived.by<MethodView[]>(() => {
    const a = this.access;
    const robux = this.selected?.robuxAmount ?? 0;
    const sendCap = a ? Math.min(a.send.dailyLeft, a.send.monthlyLeft) : 0;

    const group: MethodView = {
      id: 'group',
      title: 'Шууд цэнэглэлт',
      tag: 'Group payout',
      eta: 'Төлбөр баталгаажмагц шууд',
      detail: 'Манай группээр дамжуулан аккаунт руу тань шууд орно.',
      available: Boolean(a?.group.unlocked),
      reason: !a
        ? ''
        : a.group.unlocked
          ? ''
          : a.group.newUser
            ? a.group.hasPurchase
              ? `${a.group.purchaseDaysRemaining} хоногийн дараа нээгдэнэ (анхны худалдан авалтаас хойш ${a.group.requiredDays} хоног).`
              : `Шинэ хэрэглэгчид боломжгүй. Энэ аккаунтаар манай сайтаас Robux худалдан авснаас хойш ${a.group.requiredDays} хоногийн дараа нээгдэнэ.`
            : a.group.member
              ? `${a.group.daysRemaining} хоногийн дараа нээгдэнэ.`
              : 'Манай группд нэгдээд 14 хоног болоход автоматаар идэвхжинэ.'
    };

    const send: MethodView = {
      id: 'robux_send',
      title: 'Админтай холбогдож шууд цэнэглэх',
      tag: 'Robux Send',
      eta: '5–15 минутад',
      detail: a
        ? `Өдөрт ${formatN(a.send.dailyMax)}, сард ${formatN(a.send.monthlyMax)} Robux хүртэл. Танд өнөөдөр ${formatN(sendCap)} үлдсэн.`
        : `Өдөрт 500, сард 1,000 Robux хүртэл.`,
      available: Boolean(a?.send.available) && robux > 0 && robux <= sendCap,
      reason: !a
        ? ''
        : !a.send.available
          ? 'Одоогоор дүүрсэн байна. Дараа дахин оролдоно уу.'
          : robux > sendCap
            ? `Энэ дүн хязгаараас их байна — ${formatN(sendCap)} Robux хүртэл боломжтой.`
            : ''
    };

    const pending: MethodView = {
      id: 'gamepass',
      title: 'Энгийн цэнэглэлт',
      tag: 'Pending Robux',
      eta: '6–7 хоногийн дараа',
      detail: 'Gamepass-аар орж, Roblox-ийн Pending хугацааны дараа ашиглах боломжтой болно.',
      available: Boolean(a?.pending.available),
      reason: a && !a.pending.available ? a.pending.reason : ''
    };

    return [group, send, pending];
  });

  /** Group payout if it is open, else the fastest one that fits the amount. */
  private autoPick() {
    if (this.methodPinned) {
      const current = this.methods.find((m) => m.id === this.method);
      if (current?.available) return;
    }
    this.method = this.methods.find((m) => m.available)?.id ?? null;
  }

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------

  async boot() {
    await Promise.all([this.loadCatalogue(), this.loadPricing(), this.loadEvent(), this.restoreSession(), this.loadContact()]);

    const intent = takeIntent();
    if (intent?.kind === 'package' && this.packages.some((pkg) => pkg.id === intent.packageId)) {
      this.select(intent.packageId);
    }
  }

  async loadCatalogue() {
    this.catalogue = 'loading';
    try {
      const data = await request('/packages');
      this.packages = [...(data.packages || [])].sort((a: Package, b: Package) => a.robuxAmount - b.robuxAmount);
      this.catalogue = 'ready';
    } catch {
      this.catalogue = 'error';
    }
  }

  async loadPricing() {
    try {
      this.pricePer100 = Number((await request('/pricing')).pricePer100) || 0;
    } catch {
      this.pricePer100 = 0;
    }
  }

  async loadEvent() {
    try {
      const data = await request('/event-status');
      this.event = data.active ? { name: data.name, bonusPercent: Number(data.bonusPercent), endsAt: data.endsAt } : null;
    } catch {
      this.event = null;
    }
  }

  async loadContact() {
    try {
      this.contactUrl = (await request('/payments/methods')).contactUrl || null;
    } catch {
      this.contactUrl = null;
    }
  }

  async restoreSession() {
    if (this.demo) {
      this.session = 'in';
      this.username = demo.username;
      this.phone = 'linked';
      return;
    }
    try {
      const data = await request('/profile');
      this.session = 'in';
      this.username = data.user?.username || '';
      this.levelDiscount = Number(data.level?.discountPercent) || 0;
      const open = (data.gamePasses || []).find((row: OrderRow) => isOpen(row.status));
      if (open) this.showOrder(fromRow(open));
      const phone = await request('/phone/status').catch(() => ({ linked: false }));
      this.phone = phone.linked ? 'linked' : 'missing';
    } catch {
      this.session = 'out';
    }
  }

  // ------------------------------------------------------------------
  // Amount and methods
  // ------------------------------------------------------------------

  select(id: number) {
    if (this.order) return;
    this.selectedId = id;
    if (this.session === 'in' && this.phone === 'linked') {
      if (this.accessState === 'idle' || this.accessState === 'error') this.checkAccess();
      else this.autoPick();
    }
  }

  pick(id: MethodId) {
    const view = this.methods.find((m) => m.id === id);
    if (!view?.available) return;
    this.method = id;
    this.methodPinned = true;
  }

  /** The automatic check: group membership, Robux Send room, pending route. */
  async checkAccess() {
    this.accessState = 'checking';
    try {
      this.access = this.demo ? await demo.access() : await this.realAccess();
      this.accessState = 'ready';
      this.autoPick();
    } catch {
      this.access = null;
      this.accessState = 'error';
    }
  }

  private async realAccess(): Promise<Access> {
    const [eligibility, membership] = await Promise.all([
      request('/order/eligibility'),
      request('/group/membership').catch(() => null)
    ]);
    const m = eligibility.methods;
    const send = m?.robuxSend;
    const sendFriend = send?.available
      ? await request('/robux-send/status?checkFriend=1').then((d: { isFriend: boolean | null }) => d.isFriend).catch(() => null)
      : null;
    return {
      group: {
        unlocked: Boolean(m?.group?.visible && m.group.eligible),
        member: Boolean(m?.group?.isMember ?? membership?.isMember),
        daysRemaining: Number(m?.group?.daysRemaining ?? membership?.daysRemaining ?? 14),
        requiredDays: Number(m?.group?.requiredDays ?? membership?.requiredDays ?? 14),
        groupUrl: m?.group?.groupUrl || membership?.groupUrl || null,
        newUser: Boolean(m?.group?.newUser),
        hasPurchase: Boolean(m?.group?.hasPurchase),
        purchaseDaysRemaining: Number(m?.group?.purchaseDaysRemaining ?? 14)
      },
      send: {
        available: Boolean(send?.available),
        dailyLeft: Number(send?.orderLimit) || 0,
        monthlyLeft: Number(send?.buyerRemaining) || 0,
        dailyMax: 500,
        monthlyMax: 1000,
        friend: sendFriend
      },
      pending: {
        available: Boolean(m?.gamepass && !m.gamepass.disabled && m.gamepass.universeIds?.length),
        reason: m?.gamepass?.disabled
          ? 'Одоогоор боломжгүй байна.'
          : 'Roblox-д нэвтрэхдээ тоглоомоо сонгоогүй байна. Дахин нэвтэрч тоглоомоо тэмдэглэнэ үү.'
      }
    };
  }

  /** Opens the group page in a new tab; the demo pretends it was joined. */
  joinGroup() {
    if (this.demo) {
      demo.join();
      return;
    }
    const url = this.joinPrompt?.groupUrl || this.access?.group.groupUrl;
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }

  async signIn() {
    if (this.selected) rememberIntent({ kind: 'package', packageId: this.selected.id });
    await signInHere(RETURN_PATH);
  }

  async linkPhone(phoneNumber: string) {
    await request('/phone/link', jsonBody('POST', { phoneNumber }), 'Утасны дугаар холбогдсонгүй.');
    this.phone = 'linked';
    if (this.selected) this.checkAccess();
  }

  // ------------------------------------------------------------------
  // Pay and track
  // ------------------------------------------------------------------

  /** Creates the order and goes straight to payment. */
  async pay() {
    if (!this.selected || !this.method) return;
    if (this.demo) {
      this.showOrder(demo.order(this.selected, this.method, this.priceFor(this.selected), this.event?.bonusPercent || 0));
      await this.openPayment();
      return;
    }
    const url =
      this.method === 'group' ? '/create-group-order' : this.method === 'robux_send' ? '/create-robux-send-order' : '/create-gamepass';
    const created = await request(url, jsonBody('POST', { packageId: this.selected.id }), 'Захиалга үүсгэж чадсангүй.');
    this.showOrder({
      id: created.orderId,
      reference: created.paymentReference,
      amountMnt: Number(created.amountMnt),
      status: created.status || 'awaiting_payment',
      method: asMethod(created.deliveryMethod),
      robux: Number(created.deliveredRobux || created.requestedRobux),
      bonusPercent: Number(created.bonusPercent) || 0
    });
    await this.openPayment();
  }

  /**
   * Bonum hosted checkout (QPay, bank app, card). Leaves the page. The server
   * first checks the buyer is in our Roblox group; if not, the join prompt
   * opens instead and payment waits until they have joined.
   */
  async openPayment() {
    if (!this.order) return;
    if (this.demo) {
      if (demo.scenario === 'new' && !this.joinPrompt) {
        this.joinPrompt = { groupUrl: null, error: '' };
        return;
      }
      this.joinPrompt = null;
      demo.pay(this);
      return;
    }
    let data;
    try {
      data = await request(`/orders/${this.order.id}/bonum-invoice`, { method: 'POST' }, 'Төлбөрийн хуудас нээж чадсангүй.');
    } catch (e) {
      const body = (e as Error & { data?: { reason?: string; groupUrl?: string } }).data;
      if (body?.reason === 'group_join_required') {
        this.joinPrompt = {
          groupUrl: body.groupUrl || null,
          error: this.joinPrompt
            ? 'Таныг группд хараахан харагдахгүй байна. Roblox дээр Join дарсан эсэхээ шалгаад хэдэн секундийн дараа дахин оролдоно уу.'
            : ''
        };
        return;
      }
      throw e;
    }
    this.joinPrompt = null;
    const link = String(data.followUpLink || '');
    if (!/^https:\/\//i.test(link) && !/^\/payments\/bonum\/mock-checkout\?/.test(link)) {
      throw new Error('Төлбөрийн хуудас нээж чадсангүй.');
    }
    window.location.assign(link);
  }

  showOrder(order: Order) {
    this.order = order;
    if (!this.demo) this.poll();
  }

  private poll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    const order = this.order;
    if (!order || statusView(order.status).terminal) return;
    this.pollTimer = setTimeout(async () => {
      try {
        const data = await request('/profile');
        const row = (data.gamePasses || []).find((item: OrderRow) => item.id === order.id);
        if (row && this.order?.id === order.id) this.order = fromRow(row);
      } catch {
        /* next tick */
      }
      this.poll();
    }, 4000);
  }

  startOver() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.demo) demo.stop();
    this.joinPrompt = null;
    this.order = null;
    this.selectedId = null;
    this.method = null;
    this.methodPinned = false;
  }

  /** Demo only: re-run the checks after the scenario changes. */
  setScenario(scenario: Scenario) {
    demo.scenario = scenario;
    this.methodPinned = false;
    if (this.selected) this.checkAccess();
  }
}

export const checkout = new Checkout();
export { statusView };
