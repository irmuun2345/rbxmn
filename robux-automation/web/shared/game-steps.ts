// The steps a buyer goes through before «Энгийн цэнэглэлт» can deliver, one
// screen each. The long read of the same thing is public/game-guide.html, which
// also has the other way: releasing the game publicly. `{bot}` is the bot's name.
export type Step = { title: string; text: string; image: string; alt: string; link?: { href: string; label: string }; bot?: boolean };

const DASHBOARD = { href: 'https://create.roblox.com/dashboard/creations', label: 'create.roblox.com нээх' };

export const SELECT_STEPS: Step[] = [
	{ title: 'Тоглоомынхоо хажууд Select дарна', text: 'Доорх товчоор Roblox руу орж Continue дарна. Дараагийн хуудсыг доош гүйлгээд тоглоомынхоо хажуудах Select товчийг дарна.', image: 'select-game', alt: 'Тоглоомын хажуудах Select товч' },
	{ title: 'Хамгийн доор Continue дарна', text: 'Энэ хуудас руу өөрөө буцаж ирнэ. Дараа нь төлбөрөө үргэлжлүүлнэ.', image: 'select-continue', alt: 'Хуудасны доод хэсгийн Continue товч' }
];

export const CREATE_STEPS: Step[] = [
	{ title: 'Create in Studio дарна', text: 'Компьютер дээрээ энэ хуудсыг нээгээд өөрийн аккаунтаар нэвтэрнэ. Roblox Studio утсан дээр ажиллахгүй.', image: 'create-studio', alt: 'Create in Studio товч', link: DASHBOARD },
	{ title: 'Baseplate сонгоно', text: 'Studio нээгдэхэд яг тэр аккаунтаараа нэвтэрсэн эсэхээ шалгаад Baseplate дарна.', image: 'baseplate', alt: 'Загваруудаас эхний Baseplate' },
	{ title: 'File цэснээс Publish дарна', text: 'Зүүн дээд буланд File цэсийг нээгээд Publish дарна.', image: 'file-publish', alt: 'File цэсний Publish мөр' },
	{ title: 'Нэр өгөөд Next дарна', text: 'Name хэсэгт нэрээ англиар бичнэ. Data Sharing-ийг хүсвэл унтраагаад Next дарна.', image: 'publish-dialog', alt: 'Нэр, Data Sharing, Next товч' },
	{ title: '{bot}-г найзаар нэмнэ', text: 'Профайлыг нь нээгээд Add Friend дарна. Энэ хуудас руу буцаж ирэхэд bot шууд зөвшөөрнө.', image: 'add-friend', alt: 'Профайл дээрх Add Friend товч', bot: true },
	{ title: 'Private дээр дарна', text: 'Тоглоомоо нээгээд Game access-ийн хажуудах Private дээр дарна.', image: 'open-audience', alt: 'Game access-ийн хажуудах Private холбоос', link: DASHBOARD },
	{ title: 'Invite early testers хэсгийн Invite', text: 'Manage audience хуудсан дээр Invite early testers-ийн хажуудах Invite дарна.', image: 'invite', alt: 'Invite early testers-ийн Invite товч', link: DASHBOARD },
	{ title: '{bot}-г сонгоод Invite дарна', text: 'Нэрийнх нь ард ✓ гарсан байх ёстой. Дараа нь доорх товчоор шалгуулаад үргэлжлүүлнэ.', image: 'tick-bot', alt: 'Жагсаалтаас сонгосон bot ба Invite товч' }
];

/** What the server can find missing; worded by src/services/game-setup.js. */
export type Problem = { id: string; title: string; text: string };

const at = (image: string) => CREATE_STEPS.findIndex((step) => step.image === image);
const FRIEND_STEP = at('add-friend');

/** The step that fixes a problem. Anything else is fixed by choosing a game. */
const FIXED_AT: Record<string, number> = {
	friend: FRIEND_STEP, friend_failed: FRIEND_STEP, tester: at('invite'), age: 0, blocked: at('open-audience')
};
export const stepFor = (problem: Problem): ['create' | 'select', number] =>
	problem.id in FIXED_AT ? ['create', FIXED_AT[problem.id]] : ['select', 0];
