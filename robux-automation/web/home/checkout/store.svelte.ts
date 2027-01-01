// The landing page's checkout: amount / recharge method / pay / track, on
// one card.
//

import { request, jsonBody } from '../../../public/js/common/api.js';
import { confirmTopup, rememberCheckout, takeCheckout } from '../../../public/js/storefront/confirm-topup.js';
import { signInHere } from '../../../public/js/storefront/oauth.js';
import { openGroupWindow, watchForJoin } from '../../../public/js/common/join-watch.js';
import { statusView, isOpen, isSending, QUICK_CHECKS } from '../../../public/js/storefront/order-status-view.js';
import { takeIntent, rememberIntent } from '../../../public/js/storefront/topup.js';
import { vipView, vipMaxText } from '../../../public/js/common/vip.js';
import { quoteRobux, quoteTyped, specialsFrom, fruitById } from '../../../public/js/common/shop.mjs';
import type { Problem } from '../../shared/game-steps';
export const RETURN_PATH = '/#checkout';

export type Package = NonNullable<ReturnType<typeof quoteRobux>> & { /** One of the admin's, not the ordinary price. */ packageId?: number };
type ListedPackage = { id: number; robuxAmount: number; priceMnt: number; discountPercent: number };
export type LiveEvent = { name: string; bonusPercent: number; endsAt: string };

/** 'manual' is never picked from the list: it is "pay now, an admin sets it up". */
export type MethodId = 'fruit' | 'group' | 'robux_send' | 'gamepass' | 'manual';

export type MethodView = {
  id: MethodId;
  title: string;
  tag: string;
  eta: string;
  detail: string;
  available: boolean;
  reason: string;
};

/** Where this buyer's VIP stands; worded by public/js/common/vip.js. */
export type Vip = {
  status: 'not_member' | 'waiting' | 'ready' | 'ineligible' | 'unknown';
  eligible: boolean;
  isMember: boolean;
  hasPurchase: boolean;
  requiredDays: number;
  membershipUnlocksAt: string | null;
  unlocksAt: string | null;
  estimated: boolean;
  groupUrl: string | null;
};

/** What the server says this buyer can use. */
export type Access = {
  group: {
    enabled?: boolean;
    membershipKnown?: boolean;
    unlocked: boolean;
    member: boolean;
    daysRemaining: number;
    requiredDays: number;
    groupUrl: string | null;
    /** The most the group can send right now; null when not known. */
    maxRobux: number | null;
  };
  send: { available: boolean; disabled: boolean; dailyLeft: number; monthlyLeft: number; dailyMax: number; monthlyMax: number; friend: boolean | null; profileUrl?: string };
  /** Open unless an admin switched it off. needsGame: no game shared with us yet. */
  pending: { available: boolean; needsGame: boolean; universeIds?: string[]; reason: string };
};

/** The account a username-only order is for. Signed-in orders have none. */
export type Recipient = { id: string; username: string; displayName?: string; avatar?: string | null };

/** Whether the group can pay that account; see src/services/recipient-vip.js. */
export type GuestVip = {
  status: 'ready' | 'waiting' | 'restricted' | 'not_member' | 'low_balance' | 'unknown' | 'off';
  requiredDays?: number;
  daysRemaining?: number;
};

/** Whether a paid username order's account is in our Roblox group. */
export type GuestGroup = { isMember: boolean; requiredDays: number; groupUrl: string | null };

export type Order = {
  id: number;
  recipient?: Recipient;
  createdAt?: string;
  reference: string;
  amountMnt: number;
  status: string;
  method: MethodId;
  productName?: string;
  robux: number;
  bonusPercent: number;
  completedAt?: string;
  refundRequestedAt?: string;
  rejectionReason?: string | null;
};

type OrderRow = {
  id: number;
  recipient_id?: string;
  recipient_username?: string;
  created_at?: string;
  status: string;
  payment_reference: string;
  amount_mnt: number;
  delivery_method: string;
  name?: string;
  price: number;
  delivered_robux?: number;
  bonus_percent?: number;
  completed_at?: string;
  refund_requested_at?: string;
  rejection_reason?: string | null;
};

const asMethod = (value: string): MethodId => ((['fruit', 'group', 'robux_send', 'manual'] as string[]).includes(value) ? value as MethodId : 'gamepass');

const fromRow = (row: OrderRow): Order => ({
  id: row.id,
  recipient: row.recipient_id ? { id: row.recipient_id, username: row.recipient_username || '' } : undefined,
  createdAt: row.created_at,
  reference: row.payment_reference,
  amountMnt: Number(row.amount_mnt),
  status: row.status,
  method: asMethod(row.delivery_method),
  productName: row.delivery_method === 'fruit' ? row.name : undefined,
  robux: Number(row.delivered_robux || row.price),
  bonusPercent: Number(row.bonus_percent) || 0,
  completedAt: row.completed_at,
  refundRequestedAt: row.refund_requested_at,
  rejectionReason: row.rejection_reason
});

/** The order as the create endpoints answer it. */
const fromCreated = (created: any, method: MethodId, recipient?: Recipient): Order => ({
  id: created.orderId,
  recipient,
  reference: created.paymentReference,
  productName: created.productName,
  amountMnt: Number(created.amountMnt),
  status: created.status || 'awaiting_payment',
  method: asMethod(created.deliveryMethod || method),
  robux: Number(created.deliveredRobux || created.requestedRobux),
  bonusPercent: Number(created.bonusPercent) || 0
});

/** What the server is asked to price: one of the admin's packages, or an amount. */
const topupBody = (pkg: Package) => pkg.packageId ? { packageId: pkg.packageId } : { robuxAmount: pkg.robuxAmount };

const formatN = (n: number) => new Intl.NumberFormat('mn-MN').format(n);

class Checkout {

  shop = $state<'robux' | 'fruit'>('robux');
  amount = $state('');
  fruitId = $state('');
  fruit = $derived(this.shop === 'fruit' ? fruitById(this.fruitId) : null);
  event = $state<LiveEvent | null>(null);
  private packages = $state.raw<ListedPackage[]>([]);



  session = $state<'unknown' | 'out' | 'in'>('unknown');
  username = $state('');
  /** Ordering by username only: Roblox signs in nobody under 13. The name they
      typed is kept for their next order. */
  guestName = $state('');
  /** Whoever pays, so it stays when they order for another account. */
  guestPhone = $state('');
  /** The account that name belongs to, and how it can be delivered to. */
  guestCheck = $state<{ user: Recipient; vip: GuestVip; robux: number; amountMnt: number } | null>(null);
  /** Said above it when what they had agreed to is not so any more. */
  guestNote = $state('');
  /** Goes up whenever the name or amount changes, so late answers are dropped. */
  private guestTurn = 0;
  /** Every order placed by username from this browser. */
  guestOrders = $state<Order[]>([]);
  /** This unpaid order was to be automatic, and no longer certainly can be. */
  guestHold = $state<GuestVip | null>(null);
  userId = $state('');
  universeId = $state('');
  gateway = $state(false);
  wire = $state(false);
  checkingOrder = $state(false);
  statusError = $state('');
  private reviewedOrder: number | null = null;
  switching = $state(false);
  paymentOpening = $state(false);
  /** On the way to the payment page: the order must not show in between. */
  leaving = $state(false);
  /** The pass is being made and shown to the bot, before anything is paid. */
  preparing = $state(false);
  opening = $derived(this.paymentOpening || this.leaving);
  /** Just back from the payment page, whose answer has not reached us yet. */
  confirmingPayment = $state(false);
  /** The order finished while the buyer was watching. */
  justCompleted = $state(false);
  orderError = $state('');
  levelDiscount = $state(0);
  phone = $state<'unknown' | 'missing' | 'linked'>('unknown');

  vip = $state<Vip | null>(null);
  vipState = $state<'idle' | 'checking' | 'ready' | 'error'>('idle');
  access = $state<Access | null>(null);
  accessState = $state<'idle' | 'checking' | 'ready' | 'error'>('idle');
  method = $state<MethodId | null>(null);
  /** The buyer picked a method by hand; stop auto-picking for them. */
  methodPinned = false;

  order = $state<Order | null>(null);
  pollTimer: ReturnType<typeof setTimeout> | null = null;
  /** Quick checks left before settling to a slower pace. */
  private quickPolls = $state(0);

  /** Something happens within seconds, so the page should look like it. */
  live = $derived(Boolean(this.order && !this.statusError && (this.confirmingPayment
    || (isSending(this.order.status, this.order.method) && this.quickPolls > 0))));

  /** They were sent to the group page from a paid order, and may be back. */
  private awaitingJoin = false;
  confirmingJoin = $state(false);
  /** The group page is open and we are asking whether they have joined. */
  watchingJoin = $state(false);
  /** Why the group step after payment has not been ticked off yet. */
  groupError = $state('');
  /** Said once above an empty checkout, e.g. after cancelling. */
  notice = $state('');
  private stopJoinWatch: (() => void) | null = null;
  /** The same step for an order placed by username; null until known. */
  guestGroup = $state<GuestGroup | null>(null);
  /** What the pending route still needs from the buyer's own game. */
  gamePrompt = $state<{ kind: 'select' } | { kind: 'setup'; problems: Problem[] } | { kind: 'admin'; reason: string | null } | null>(null);
  /** Our Facebook page, for admin-delivered orders once paid. */
  contactUrl = $state<string | null>(null);
  /** An admin may be offered on a username order; the dashboard's switch. */
  guestManual = $state(true);

  /** The admin's packages that beat the ordinary price: «Special багц». */
  specials = $derived<Package[]>(specialsFrom(this.packages, this.levelDiscount));
  selected = $derived<Package | null>(this.shop === 'fruit'
    ? (this.fruit ? quoteRobux(this.fruit.amount) : null)
    : this.quoteFor(this.amount));

  private quoteFor(text: unknown): Package | null {
    return quoteTyped(text, this.specials, this.levelDiscount);
  }

  priceFor(pkg: Package) {
    return pkg.total;
  }

  bonusFor(pkg: Package) {
    return this.event && !this.fruit ? Math.round(pkg.robuxAmount * (this.event.bonusPercent / 100)) : 0;
  }

  /** The three recharge methods, as the card shows them for this amount. */
  methods = $derived.by<MethodView[]>(() => {
    if (this.shop === 'fruit') return [{
      id:'fruit', title:'Permanent Fruit', tag:'Blox Fruits', eta:'Оператор хүргэнэ',
      detail:'Захиалгын кодоо Facebook хуудсанд (Cyraph Studios) эсвэл support@rbx.mn хаягаар илгээнэ үү.', available:true, reason:''
    }];
    const a = this.access;
    const robux = this.selected ? this.selected.robuxAmount + this.bonusFor(this.selected) : 0;
    const sendCap = a ? Math.min(a.send.dailyLeft, a.send.monthlyLeft) : 0;

    const vipMax = a?.group.unlocked ? a.group.maxRobux : null;
    const overMax = vipMax !== null && robux > vipMax;
    const group: MethodView = {
      id: 'group',
      title: 'Шууд цэнэглэлт',
      tag: 'VIP',
      eta: 'Төлбөр баталгаажмагц шууд',
      detail: 'Админд бичих шаардлагагүй. Группээр автоматаар орно.',
      available: Boolean(a?.group.unlocked) && !overMax,
      reason: overMax ? vipMaxText(vipMax!) : this.groupReason()
    };

    const send: MethodView = {
      id: 'robux_send',
      title: 'Админаар цэнэглүүлэх',
      tag: 'Robux Send',
      eta: '5–15 минутад',
      detail: 'Төлсний дараа кодоо админд илгээнэ. Одоо ' + formatN(sendCap) + ' Robux хүртэл.',
      available: Boolean(a?.send.available) && robux > 0 && robux <= sendCap,
      reason: !a
        ? ''
        : a.send.disabled
          ? 'Одоогоор боломжгүй байна.'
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
      eta: '5 орчим хоног хүлээнэ',
      detail: 'Game Pass зарагдсаны дараа Pending хэсэгт орно. Энэ хугацаанд зарцуулах боломжгүй.',
      available: Boolean(a?.pending.available),
      reason: a && !a.pending.available ? a.pending.reason : ''
    };

    // Straight away and with no admin: nothing else is worth choosing.
    return group.available ? [group] : [group, pending, send];
  });

  private groupReason() {
    if (!this.vip) return 'VIP эрх нээгдээгүй байна.';
    const { title, text } = vipView(this.vip);
    return `${title} ${text}`;
  }

  /** Prefer VIP, then what works right now, then what needs a game first. */
  private autoPick() {
    if (this.methodPinned) {
      const current = this.methods.find((m) => m.id === this.method);
      if (current?.available) return;
    }
    const open = this.methods.filter((m) => m.available);
    const ready = open.find((m) => m.id !== 'gamepass' || !this.access?.pending.needsGame);
    this.method = (ready || open[0])?.id ?? null;
  }

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------

  async boot() {
    const intent = takeIntent();
    // A name typed on /app: known before the order form is first drawn.
    if (intent?.kind === 'guest') this.guestName = String(intent.username || '');
    await Promise.all([this.loadEvent(), this.loadPackages(), this.restoreSession(), this.loadContact()]);
    if (this.selected && this.session === 'in' && this.phone === 'linked') this.syncMethod();

    if (intent?.kind === 'guest') {
      if (this.quoteFor(intent.value)) this.enterAmount(String(intent.value));
      else if (this.session === 'out' && this.guestName) this.notice = `@${this.guestName} аккаунтад авна. Robux-ын хэмжээгээ сонгоно уу.`;
    }
    else if (intent?.kind === 'fruit' && fruitById(intent.fruitId)) this.chooseFruit(intent.fruitId);
    else if (intent?.kind === 'quantity' && this.quoteFor(intent.value)) {
      // Back from choosing a game: keep the method they went for.
      if (intent.method) {
        this.method = intent.method;
        this.methodPinned = true;
      }
      this.enterAmount(String(intent.value));
    }
    else if (new URLSearchParams(location.search).get('shop') === 'fruit') this.changeShop('fruit');
  }

  async loadEvent() {
    try {
      const data = await request('/event-status');
      this.event = data.active ? { name: data.name, bonusPercent: Number(data.bonusPercent), endsAt: data.endsAt } : null;
    } catch {
      this.event = null;
    }
  }

  async loadPackages() {
    try {
      this.packages = (await request('/packages')).packages;
    } catch { /* The ordinary prices still work without them. */ }
  }

  /** An order was refused: the special may have ended or been repriced. */
  private async recheckSpecial(pkg: Package) {
    if (!pkg.packageId) return;
    await this.loadPackages();
    if (this.selected?.total !== pkg.total) this.forgetGuestCheck();
  }

  async loadContact() {
    try {
      const data = await request('/payments/methods');
      this.gateway = Boolean(data.available ?? data.bonum);
      this.wire = data.provider === 'wire';
      this.contactUrl = data.contactUrl || null;
      this.guestManual = data.guestManual !== false;
    } catch {
      this.contactUrl = null;
    }
  }

  async restoreSession() {
    try {
      const data = await request('/profile');
      this.session = 'in';
      this.username = data.user?.username || '';
      this.userId = String(data.user.id);
      this.levelDiscount = Number(data.level?.discountPercent) || 0;
      this.phone = data.phoneLinked ? 'linked' : 'missing';
      // Asked now, not once an amount is picked: it is usually answered by then.
      this.checkAccess();
      const returned = takeCheckout();
      const resumed = this.resumeOrder(data.gamePasses, returned);
      if (data.guest) {
        const rows = await this.loadGuestOrders();
        if (!resumed) this.resumeOrder(rows.filter((row) => String(row.id) === returned), returned);
      }
    } catch (e) {
      if ((e as Error & { data?: { guest?: boolean } }).data?.guest) {
        const rows = await this.loadGuestOrders(), returned = takeCheckout();
        // They came for the list, unless they are just back from paying.
        this.resumeOrder(location.hash === '#my-orders' ? rows.filter((row) => String(row.id) === returned) : rows, returned);
      }
      this.session = 'out';
    }
  }

  /** Back to the order they went off to pay, or else to one still open. */
  private resumeOrder(rows: OrderRow[] = [], returned: string | null) {
    const open = rows.find(row => String(row.id) === returned) ||
      rows.filter(row => isOpen(row.status)).sort((a,b) => b.id - a.id)[0];
    if (!open) return false;
    this.showOrder(fromRow(open));
    if (String(open.id) === returned && open.status === 'awaiting_payment') this.confirmPayment();
    return true;
  }

  async loadGuestOrders(): Promise<OrderRow[]> {
    try {
      const rows: OrderRow[] = (await request('/guest/orders')).gamePasses;
      this.listGuestOrders(rows);
      return rows;
    } catch {
      return [];
    }
  }

  private listGuestOrders(rows: OrderRow[]) {
    this.guestOrders = rows.filter((row) => row.status !== 'cancelled').map(fromRow);
  }

  openGuestOrder(order: Order) {
    if (this.paymentOpening || this.leaving || this.preparing) return;
    this.startOver();
    this.showOrder(order);
    this.refreshOrder();
  }

  /** Another name or amount: whatever was found out before is not about it. */
  forgetGuestCheck() {
    this.guestTurn += 1;
    this.guestCheck = null;
    this.guestNote = '';
  }

  // ------------------------------------------------------------------
  // Amount and methods
  // ------------------------------------------------------------------

  changeShop(shop: 'fruit' | 'robux') {
    if (this.order || this.paymentOpening) return;
    this.shop = shop;
    this.forgetGuestCheck();
    this.methodPinned = false;
    this.method = null;
    if (this.selected) this.syncMethod();
  }

  chooseFruit(id:string) {
    if (this.order || this.paymentOpening) return;
    this.fruitId = id;
    this.changeShop('fruit');
  }

  enterAmount(text:string) {
    if (this.order || this.paymentOpening) return;
    this.amount = text;
    this.forgetGuestCheck();
    if (!this.selected) return;
    this.notice = '';
    this.syncMethod();
  }

  private syncMethod() {
    if (this.shop === 'fruit') {
      this.method = 'fruit';
      return;
    }
    if (this.session === 'in' && this.phone === 'linked') {
      if (this.accessState === 'idle' || this.accessState === 'error') this.checkAccess();
      else this.autoPick();
    }
  }

  pick(id: MethodId) {
    const view = this.methods.find((m) => m.id === id);
    if (this.paymentOpening || !view?.available) return;
    this.method = id;
    this.methodPinned = true;
  }

  /** The picked method runs on a game, and none has been shared with us. */
  get needsGame() {
    return this.method === 'gamepass' && Boolean(this.access?.pending.needsGame);
  }

  /** Where VIP stands, asked as soon as the buyer is signed in. Moves no Robux. */
  async loadVip() {
    if (this.vipState === 'checking') return;
    this.vipState = 'checking';
    try {
      this.vip = await request('/group/membership');
      this.vipState = 'ready';
    } catch (e) {
      this.vip = null;
      this.vipState = (e as Error & { data?: { reason?: string } }).data?.reason === 'group_not_configured' ? 'idle' : 'error';
    }
  }

  /** The automatic check: group membership, Robux Send room, pending route. */
  async checkAccess() {
    if (this.accessState === 'checking') return;
    this.accessState = 'checking';
    if (!this.vip) this.vipState = 'checking';
    try {
      this.access = await this.realAccess();
      const ids = this.access.pending.universeIds || [];
      if (!ids.includes(this.universeId)) this.universeId = ids.length === 1 ? ids[0] : '';
      this.accessState = 'ready';
      this.autoPick();
    } catch {
      this.method = null;
      this.access = null;
      this.accessState = 'error';
      if (!this.vip) this.vipState = 'error';
    }
  }

  private async realAccess(): Promise<Access> {
    const {methods: m} = await request('/order/eligibility');
    if (m.group?.visible && !m.group.error) {
      this.vip = m.group;
      this.vipState = 'ready';
    } else if (!this.vip) this.vipState = m.group?.visible ? 'error' : 'idle';
    const send = m?.robuxSend;
    // Checking friendship can accept a Roblox request. Only do it for the selected route.
    const sendFriend = null;
    return {
      group: {
        enabled: Boolean(m.group?.visible),
        membershipKnown: typeof m.group?.isMember === 'boolean',
        unlocked: Boolean(m?.group?.visible && m.group.eligible),
        member: Boolean(m?.group?.isMember),
        daysRemaining: Number(m?.group?.daysRemaining ?? 14),
        requiredDays: Number(m?.group?.requiredDays ?? 14),
        groupUrl: m?.group?.groupUrl || null,
        maxRobux: m?.group?.maxRobux ?? null
      },
      send: {
        available: Boolean(send?.available),
        disabled: Boolean(send?.disabled),
        dailyLeft: Number(send?.orderLimit) || 0,
        monthlyLeft: Number(send?.buyerRemaining) || 0,
        dailyMax: 500,
        monthlyMax: 1000,
        profileUrl: send?.botProfileUrl,
        friend: sendFriend
      },
      pending: {
        available: Boolean(m?.gamepass && !m.gamepass.disabled),
        needsGame: Boolean(m?.gamepass && !m.gamepass.disabled && !m.gamepass.universeIds?.length),
        universeIds: m.gamepass?.universeIds || [],
        reason: 'Одоогоор боломжгүй байна.'
      }
    };
  }

  /** Where to ask, through our server, whether the order's account has joined. */
  private groupPath(order: Order) {
    return order.recipient ? `/guest/orders/${order.id}/group` : '/group/membership';
  }

  /** From a paid order: opens the group page and notices when they have joined. */
  joinGroup() {
    const order = this.order;
    this.groupError = '';
    const url = order?.recipient ? this.guestGroup?.groupUrl : this.vip?.groupUrl || this.access?.group.groupUrl;
    if (!order || !url) return;
    this.awaitingJoin = true;
    this.watchingJoin = true;
    openGroupWindow(url);
    this.stopJoinWatch?.();
    this.stopJoinWatch = watchForJoin(
      () => {
        this.endJoinWatch();
        const group = order.recipient ? this.guestGroup : this.vip;
        if (group) group.isMember = true;
        this.checkGroup();
      },
      () => this.endJoinWatch(),
      this.groupPath(order)
    );
  }

  private endJoinWatch() {
    this.stopJoinWatch?.();
    this.stopJoinWatch = null;
    this.watchingJoin = false;
  }

  /**
   * The buyer is back on our tab after the group page. Checked at once rather
   * than at the next beat of the watch.
   */
  async returnedFromGroup() {
    if (!this.awaitingJoin || document.hidden) return;
    this.awaitingJoin = false;
    await this.checkGroup();
  }

  /**
   * The group step on a paid order: asks Roblox, through our server, whether
   * they are a member. A new one can take a few seconds to show.
   */
  async checkGroup() {
    const order = this.order;
    if (!order || this.confirmingJoin) return;
    this.confirmingJoin = true;
    this.groupError = '';
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 2000));
        const group = await request(this.groupPath(order));
        if (this.order?.id !== order.id) return;
        // The watch may have seen them join while this was on its way.
        if (!group.isMember && (order.recipient ? this.guestGroup : this.vip)?.isMember) continue;
        if (order.recipient) this.guestGroup = group;
        else {
          this.vip = group;
          this.vipState = 'ready';
        }
        if (group.isMember) return this.endJoinWatch();
      }
      if (!(order.recipient ? this.guestGroup : this.vip)?.isMember) this.groupError = 'Таныг группд хараахан харагдахгүй байна. Roblox дээр Join дарсан эсэхээ шалгаад дахин оролдоно уу.';
    } catch (e) {
      if (this.order?.id === order.id) this.groupError = (e as Error).message;
    } finally { this.confirmingJoin = false; }
  }

  /** A paid username order is on screen. No answer means no prompt. */
  async loadGuestGroup(id: number) {
    this.guestGroup = null;
    const group = await request(`/guest/orders/${id}/group`).catch(() => null);
    if (this.order?.id === id) this.guestGroup = group;
  }

  async switchAccount() {
    if (this.switching) return;
    this.switching = true;
    try {
      await this.signIn();
    } finally { this.switching = false; }
  }

  async logOut() {
    if (this.switching) return;
    this.switching = true;
    try {
      await request('/logout', { method: 'POST' }, 'Гарч чадсангүй. Дахин оролдоно уу.');
      // Which order they went off to pay is theirs, not the next person's.
      takeCheckout();
      window.location.replace('/');
    } finally { this.switching = false; }
  }

  /** False when they closed the login guide and stayed. */
  async signIn(guided = false) {
    if (this.fruit) rememberIntent({kind:'fruit', fruitId:this.fruit.id});
    else if (this.selected) rememberIntent({kind:'quantity', value:this.selected.robuxAmount, method:this.methodPinned ? this.method : null});
    return signInHere(RETURN_PATH, { guided });
  }

  async linkPhone(phoneNumber: string) {
    await request('/phone/link', jsonBody('POST', { phoneNumber }), 'Утасны дугаар холбогдсонгүй.');
    this.phone = 'linked';
    if (this.selected) this.syncMethod();
  }

  // ------------------------------------------------------------------
  // Pay and track
  // ------------------------------------------------------------------

  /** `placed`: the order exists, so its recipient is settled. */
  private async review(order: Pick<Order, 'method' | 'robux' | 'amountMnt' | 'productName' | 'recipient'>, placed = false, informed = false) {
    const { method, robux, amountMnt, productName, recipient } = order;
    return confirmTopup({ username: recipient?.username || this.username, method, robux, amountMnt, productName, informed,
      guest: recipient ? { displayName: recipient.displayName, avatar: recipient.avatar, fixed: placed } : null,
      firstTopup: !recipient && this.vip ? !this.vip.hasPurchase : undefined,
      switchAccount: () => this.switchAccount() });
  }

  /** The steps are done and checked: this is the game to deliver on. */
  useGame(universeId: string) {
    this.gamePrompt = null;
    this.universeId = universeId;
    if (!this.access) return;
    this.access.pending.needsGame = false;
    if (!this.access.pending.universeIds?.includes(universeId)) this.access.pending.universeIds = [universeId];
  }

  /** Shows what an admin would do for them, before anything is paid. */
  askAdmin() {
    this.gamePrompt = { kind: 'admin', reason: null };
  }

  /** They could not get the game or pass ready: pay now, an admin does it. */
  async payAdminSetup() {
    await this.pay(true);
  }

  /**
   * Makes the game pass and has the bot look at it, so the payment window only
   * opens for a pass that can really be bought. False when it opened something
   * else instead: the game steps, the admin offer, or an order already waiting.
   */
  private async passReady(pkg: Package) {
    this.preparing = true;
    try {
      const made = await request('/gamepass/prepare', jsonBody('POST', {
        ...topupBody(pkg), recipientId: this.userId, universeId: this.universeId
      }), 'Game Pass бэлдэж чадсангүй. Дахин оролдоно уу.');
      if (!made.orderId) return true;
      this.showOrder(fromCreated(made, 'gamepass'));
      return false;
    } catch (e) {
      if (!this.explain(e as Error)) {
        await this.recheckSpecial(pkg);
        throw e;
      }
      return false;
    } finally { this.preparing = false; }
  }

  /** Opens whatever helps with a refused game pass. False if nothing does. */
  private explain(error: Error & { data?: { reason?: string; problems?: Problem[] } }) {
    const reason = error.data?.reason || '';
    if (reason === 'experience_not_ready') this.gamePrompt = { kind: 'setup', problems: error.data?.problems || [] };
    else if (reason === 'no_authorized_universe') this.gamePrompt = { kind: 'select' };
    else if (['bot_cannot_see', 'pass_failed'].includes(reason) && this.contactUrl) this.gamePrompt = { kind: 'admin', reason: error.message };
    else return false;
    return true;
  }

  async pay(adminSetup = false) {
    const pkg = this.selected, picked = this.method;
    const method: MethodId | null = adminSetup ? 'manual' : picked;
    const fruit = this.fruit;
    if (!pkg || !method || this.order || this.paymentOpening || this.preparing || (method === 'fruit') !== Boolean(fruit)) return;
    if (!fruit && (!this.access || this.accessState !== 'ready')) return;
    if (!adminSetup && this.needsGame) {
      this.gamePrompt = { kind: 'select' };
      return;
    }
    if (method === 'gamepass' && !await this.passReady(pkg)) return;
    const robux = fruit ? 0 : pkg.robuxAmount + this.bonusFor(pkg);
    const price = this.priceFor(pkg);
    if (!await this.review({ method, robux, amountMnt: price, productName: fruit?.title }, false, adminSetup)) return;
    this.gamePrompt = null;
    if (fruit !== this.fruit || picked !== this.method || this.selected !== pkg || price !== this.priceFor(pkg)) return;
    this.paymentOpening = true;
    try {
      const url = fruit ? '/create-fruit-order' : method === 'group' ? '/create-group-order' : method === 'robux_send' ? '/create-robux-send-order' : method === 'manual' ? '/create-manual-order' : '/create-gamepass';
      const created = await request(url, jsonBody('POST', {
        ...(fruit ? {fruitId:fruit.id} : topupBody(pkg)), recipientId: this.userId,
        universeId: method === 'gamepass' ? this.universeId : undefined
      }), 'Захиалга үүсгэж чадсангүй.');
      this.showOrder(fromCreated(created, method));
      const actual = this.order as Order | null;
      if (!actual || actual.method !== method || actual.productName !== fruit?.title || actual.amountMnt !== price || actual.robux !== robux) return;
      this.reviewedOrder = actual.id;
      await this.openPayment();
    } catch (e) {
      if (!this.explain(e as Error)) {
        await this.recheckSpecial(pkg);
        throw e;
      }
    } finally { this.paymentOpening = false; }
  }

  /**
   * Whose name this is and, for Robux, whether it can be delivered to by
   * itself. If so the review opens; if not, BuyGate shows what they can do.
   */
  async findGuest(name: string) {
    const fruit = this.fruit;
    if (!this.selected || this.session !== 'out' || this.order || this.paymentOpening) return;
    this.forgetGuestCheck();
    const turn = this.guestTurn, price = this.priceFor(this.selected);
    const { user } = await request('/guest/recipient', jsonBody('POST', { username: name }), 'Аккаунтыг шалгаж чадсангүй. Дахин оролдоно уу.');
    if (turn !== this.guestTurn) return;
    this.guestName = user.username;
    if (fruit) await this.orderForGuest(user, 'fruit', 0, price);
    else await this.checkGuest(user);
  }

  /** Asks again; the button beside "could not be checked". */
  async recheckGuest() {
    if (this.guestCheck) await this.checkGuest(this.guestCheck.user);
  }

  private async checkGuest(user: Recipient, note = '') {
    const pkg = this.selected, turn = ++this.guestTurn;
    if (!pkg) return;
    let found;
    try {
      found = await request('/guest/vip', jsonBody('POST', { recipientId: user.id, ...topupBody(pkg) }),
        'Аккаунтыг шалгаж чадсангүй. Дахин оролдоно уу.');
    } catch (e) {
      await this.recheckSpecial(pkg);
      throw e;
    }
    if (turn !== this.guestTurn) return;
    this.guestManual = found.guestManual !== false;
    this.guestCheck = { user, vip: found.vip, robux: Number(found.robux), amountMnt: Number(found.amountMnt) };
    this.guestNote = note;
    if (found.vip.status === 'ready' && !note) await this.buyForGuest('group');
  }

  /** On to the review for the account and price that were just checked. */
  async buyForGuest(method: 'group' | 'manual') {
    const check = this.guestCheck;
    if (check) await this.orderForGuest(check.user, method, check.robux, check.amountMnt);
  }

  private async orderForGuest(user: Recipient, method: 'group' | 'manual' | 'fruit', robux: number, amountMnt: number) {
    const pkg = this.selected, fruit = this.fruit, turn = this.guestTurn;
    if (!pkg || this.order || this.paymentOpening) return;
    if (!await this.review({ recipient: user, method, robux, amountMnt, productName: fruit?.title })) return;
    if (turn !== this.guestTurn || this.order) return;
    this.paymentOpening = true;
    try {
      const created = await request('/guest/orders', jsonBody('POST', {
        recipientId: user.id, phoneNumber: this.guestPhone, ...(fruit ? { fruitId: fruit.id } : { ...topupBody(pkg), method, robux, amountMnt })
      }), 'Захиалга үүсгэж чадсангүй.');
      this.showOrder(fromCreated(created, method, user));
      this.loadGuestOrders();
      const actual = this.order as Order | null;
      // An order they had not finished comes back as it was: let them look first.
      if (!actual || actual.method !== method || actual.productName !== fruit?.title || actual.amountMnt !== amountMnt || actual.robux !== robux) return;
      this.reviewedOrder = actual.id;
      await this.openPayment();
    } catch (e) {
      const { message, data } = e as Error & { data?: { reason?: string; vip?: GuestVip } };
      if (data?.reason === 'manual_disabled') this.guestManual = false;
      if (data?.reason === 'guest_vip_changed' && data.vip && this.guestCheck) {
        this.guestCheck.vip = data.vip;
        this.guestNote = message;
      } else {
        await this.recheckSpecial(pkg);
        if (data?.reason !== 'price_changed') throw e;
        await this.checkGuest(user, message);
      }
    } finally { this.paymentOpening = false; }
  }

  /** Their choice, on an unpaid order whose automatic delivery fell through. */
  async handToOperator() {
    const order = this.order;
    if (!order?.recipient || !this.guestHold || this.paymentOpening) return;
    if (!await this.review({ ...order, recipient: { ...order.recipient }, method: 'manual' }, true)) return;
    if (this.order?.id !== order.id) return;
    try {
      await request(`/guest/orders/${order.id}/operator`, jsonBody('POST', { confirmed: true }));
    } catch (e) {
      if ((e as Error & { data?: { reason?: string } }).data?.reason === 'manual_disabled') this.guestManual = false;
      throw e;
    }
    this.order = { ...order, method: 'manual' };
    this.guestHold = null;
    this.reviewedOrder = order.id;
    await this.openPayment();
  }

  async openPayment() {
    const current = this.order;
    if (!current || !['awaiting_payment','payment_rejected'].includes(current.status)) return;
    this.orderError = '';
    if (this.reviewedOrder !== current.id) {
      if (!await this.review(current, true)) return;
      if (this.order?.id !== current.id || this.order.status !== current.status) return;
      this.reviewedOrder = current.id;
    }
    this.leaving = true;
    let data;
    try {
      data = await request(`/orders/${current.id}/checkout`, jsonBody('POST', { recipientId: current.recipient?.id ?? this.userId, confirmed: true }), 'Төлбөрийн хуудас нээж чадсангүй.');
    } catch (e) {
      this.leaving = false;
      const body = (e as Error & { data?: { reason?: string; groupUrl?: string; vip?: GuestVip } }).data;
      if (body?.reason === 'guest_vip_changed' && body.vip) {
        this.guestHold = body.vip;
        return;
      }
      this.reviewedOrder = null;
      this.orderError = (e as Error).message;
      throw e;
    }
    this.reviewedOrder = null;
    this.guestHold = null;
    const link = String(data.followUpLink || '');
    if (!/^https:\/\//i.test(link)) {
      this.leaving = false;
      this.orderError = 'Төлбөрийн хуудас нээж чадсангүй.';
      throw new Error(this.orderError);
    }
    rememberCheckout(current.id);
    window.location.assign(link);
    // Still here after a while: the page never opened. Give the order back.
    setTimeout(() => { this.leaving = false; }, 15000);
  }

  showOrder(order: Order) {
    this.notice = '';
    this.order = order;
    this.guestHold = null;
    this.justCompleted = this.confirmingPayment = false;
    this.quickPolls = QUICK_CHECKS;
    this.poll();
  }

  private confirmPayment() {
    this.confirmingPayment = true;
    // They may have come back without paying; then the pay button returns.
    setTimeout(() => { this.confirmingPayment = false; }, 20000);
  }

  async requestRefund(order: Order) {
    if (this.order?.id !== order.id) return;
    const result = await request(`/orders/${order.id}/refund`, jsonBody('POST', {confirmed:true}));
    if (this.order?.id === order.id && this.order.status === order.status) {
      this.order = {...order, status:result.status};
      this.statusError = this.orderError = '';
    }
  }

  /** Unpaid orders only; the server also closes the payment page. */
  async cancelOrder(order: Order) {
    await request(`/orders/${order.id}/cancel`, jsonBody('POST', { confirmed: true }));
    if (this.order?.id !== order.id) return;
    this.startOver();
    this.notice = 'Захиалгыг цуцаллаа.';
  }

  async refreshOrder() {
    const order = this.order;
    if (!order || this.checkingOrder) return;
    this.checkingOrder = true;
    try {
      const data = await request(order.recipient ? '/guest/orders' : '/profile');
      const row = (data.gamePasses || []).find((item: OrderRow) => item.id === order.id);
      if (order.recipient) this.listGuestOrders(data.gamePasses);
      if ((!order.recipient && String(data.user.id) !== this.userId) || !row) {
        this.statusError = 'Аккаунт өөрчлөгдсөн байж магадгүй. Хуудсаа шинэчилнэ үү.';
        this.reviewedOrder = null;
        return;
      }
      if (this.order?.id === order.id && this.order.status === order.status) {
        this.order = { ...fromRow(row), recipient: order.recipient };
        this.statusError = '';
        if (row.status !== order.status) {
          this.orderError = '';
          this.confirmingPayment = false;
          this.quickPolls = QUICK_CHECKS;
          this.justCompleted = row.status === 'completed';
        }
      }
    } catch {
      this.statusError = 'Төлөв шинэчлэгдсэнгүй. Мөнгө суутгагдсан бол дахин төлөхгүйгээр төлөвөө шалгана уу.';
    } finally { this.checkingOrder = false; }
  }

  private poll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (!this.order || statusView(this.order.status).terminal) return;
    this.pollTimer = setTimeout(async () => {
      if (!document.hidden) {
        await this.refreshOrder();
        if (this.quickPolls > 0) this.quickPolls -= 1;
      }
      this.poll();
    }, this.live ? 2000 : 5000);
  }

  /** `forget`: the next order is for somebody else. */
  startOver(forget = false) {
    if (forget) this.guestName = '';
    this.confirmingPayment = this.justCompleted = false;
    this.reviewedOrder = null;
    this.orderError = this.statusError = '';
    this.access = null;
    this.accessState = 'idle';
    this.universeId = '';
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.endJoinWatch();
    this.awaitingJoin = false;
    this.guestGroup = null;
    this.groupError = '';
    // The one being left stays in the list, as it is now.
    if (this.order?.recipient) this.loadGuestOrders();
    this.order = null;
    this.guestHold = null;
    this.forgetGuestCheck();
    this.amount = '';
    this.fruitId = '';
    this.method = null;
    this.methodPinned = false;
    // A finished order may just have started the VIP clock.
    if (this.session === 'in') this.loadVip();
  }
}

export const checkout = new Checkout();
export { statusView };
