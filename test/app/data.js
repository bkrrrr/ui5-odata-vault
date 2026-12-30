// The sample data, made by a rule: 47 orders (more than two pages of 20), with gaps, umlauts, quotes and big numbers.
const CITIES = ["Berlin", "Århus", "Köln", "berlin", null, "Zürich"];
const TITLES = ["Desk", "desk lamp", "Office chair", "O'Neill board", "Äpfel & Birnen", "50% off", null, "Übergröße", "a/b (c)", "Desk"];

const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const customers = CITIES.map((city, i) => ({ ID: i + 1, name: `Customer ${String.fromCharCode(70 - i)}`, city }));
const orders = Array.from({ length: 47 }, (_, i) => ({
	ID: guid(1, i + 1),
	number: 1000 + i,
	title: TITLES[i % TITLES.length],
	status: "OAX"[i % 3],
	urgent: i % 7 === 0 ? null : i % 2 === 0,
	dueOn: i % 5 === 0 ? null : `2026-${String(i % 12 + 1).padStart(2, "0")}-15`,
	pickup: `${String(8 + i % 10).padStart(2, "0")}:30:00`,
	total: i % 6 === 0 ? null : `${(i * 37) % 200 - 20}.${i % 2 ? "50" : "05"}`,
	weight: i / 8,
	serial: String(9007199254740993n + BigInt(i % 4)), // more than a JavaScript number can hold
	customer_ID: i % 9 === 0 ? null : i % customers.length + 1,
	modifiedAt: `2026-06-${String(i % 28 + 1).padStart(2, "0")}T10:00:00.${i % 10}23Z`
}));
const items = orders.flatMap((order, i) => Array.from({ length: i % 4 }, (_, n) => ({
	ID: guid(2, i * 10 + n), order_ID: order.ID, position: (n + 1) * 10, product: `Part ${(i + n) % 5}`,
	quantity: (i * n) % 11, price: `${n + 1}.10`
})));

const stock = Array.from({ length: 5 }, (_, i) => ({ product: `Part ${i}`, warehouse: "ABABA"[i], amount: i * 100 }));

const assortment = customers.flatMap(({ ID }) => [0, 1].map((n) => ({ customer: ID, product: `Part ${(ID + n) % 5}` })));

export default { "shop.Assortment": assortment, "shop.Customers": customers, "shop.Stock": stock, "shop.Orders": orders, "shop.Items": items,
	"shop.Notes": [{ ID: 1, text: "Hello" }] };
