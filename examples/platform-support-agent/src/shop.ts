/**
 * Kiln & Co., a small ceramics shop that does not exist: its catalog, its orders and its policies, and
 * the tools its support agent may use over them. Every tool runs here, on the shop's own server. The
 * public catalog tools are offered over the shop's MCP server, which the platform calls directly; the
 * order tools are offered as function tools, which the platform hands back to this server to run, so
 * order data is only ever read where it lives.
 *
 * Order dates are relative to today, so the sample orders tell the same story whenever the demo runs.
 */

export interface IProduct {
  sku: string;
  name: string;
  color: string;
  price: number;
  stock: number;
  /** When an out-of-stock product comes back, as `YYYY-MM-DD`. */
  restock?: string;
  description: string;
}

export interface IOrder {
  orderNumber: string;
  email: string;
  placedOn: string;
  items: { sku: string; quantity: number }[];
  status: 'processing' | 'shipped' | 'delivered';
  shippedOn?: string;
  deliveredOn?: string;
  estimatedDelivery?: string;
  carrier?: string;
  tracking?: string;
}

export interface IReturn {
  returnId: string;
  orderNumber: string;
  sku: string;
  quantity: number;
  reason: string;
  refund: number;
  createdAt: string;
  /** The agent's tool call that created it, so the same call asked again gets the same answer. */
  toolCallId?: string;
}

/** Where created returns are kept. */
export interface IReturnStore {
  get(orderNumber: string, sku: string): Promise<IReturn | undefined>;
  put(entry: IReturn): Promise<void>;
}

export const RETURN_WINDOW_DAYS = 30;

const day = (today: Date, offset: number): string =>
  new Date(today.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

export function catalog(today: Date): IProduct[] {
  return [
    {
      sku: 'MUG-CLASSIC-RED',
      name: 'Classic Mug',
      color: 'red',
      price: 18,
      stock: 12,
      description: '350 ml stoneware mug with a glossy glaze.',
    },
    {
      sku: 'MUG-CLASSIC-BLUE',
      name: 'Classic Mug',
      color: 'blue',
      price: 18,
      stock: 7,
      description: '350 ml stoneware mug with a glossy glaze.',
    },
    {
      sku: 'MUG-CLASSIC-WHITE',
      name: 'Classic Mug',
      color: 'white',
      price: 18,
      stock: 0,
      restock: day(today, 8),
      description: '350 ml stoneware mug with a glossy glaze.',
    },
    {
      sku: 'TUMBLER-TRAVEL-SAGE',
      name: 'Travel Tumbler',
      color: 'sage',
      price: 26,
      stock: 4,
      description: '400 ml lidded tumbler; the lid is silicone.',
    },
    {
      sku: 'BOWL-NOODLE-INDIGO',
      name: 'Noodle Bowl',
      color: 'indigo',
      price: 24,
      stock: 9,
      description: 'Deep 18 cm bowl with a speckled indigo glaze.',
    },
    {
      sku: 'PLATE-DINNER-SAND',
      name: 'Dinner Plate',
      color: 'sand',
      price: 16,
      stock: 20,
      description: '27 cm matte plate.',
    },
    {
      sku: 'TEAPOT-ROUND-CELADON',
      name: 'Round Teapot',
      color: 'celadon',
      price: 58,
      stock: 2,
      description: '800 ml teapot with a removable steel infuser.',
    },
    {
      sku: 'VASE-BUD-ASH',
      name: 'Bud Vase',
      color: 'ash',
      price: 22,
      stock: 0,
      restock: day(today, 29),
      description: '12 cm vase with an unglazed foot; hand wash only.',
    },
  ];
}

export function orders(today: Date): IOrder[] {
  return [
    {
      orderNumber: '1042',
      email: 'mina@example.com',
      placedOn: day(today, -5),
      items: [{ sku: 'MUG-CLASSIC-RED', quantity: 2 }],
      status: 'shipped',
      shippedOn: day(today, -3),
      estimatedDelivery: day(today, 2),
      carrier: 'Parcel Post',
      tracking: 'PP-77120458',
    },
    {
      orderNumber: '1057',
      email: 'jun@example.com',
      placedOn: day(today, -1),
      items: [
        { sku: 'TEAPOT-ROUND-CELADON', quantity: 1 },
        { sku: 'PLATE-DINNER-SAND', quantity: 4 },
      ],
      status: 'processing',
      estimatedDelivery: day(today, 5),
    },
    {
      orderNumber: '1013',
      email: 'alex@example.com',
      placedOn: day(today, -22),
      items: [{ sku: 'BOWL-NOODLE-INDIGO', quantity: 2 }],
      status: 'delivered',
      shippedOn: day(today, -20),
      deliveredOn: day(today, -17),
      carrier: 'Parcel Post',
      tracking: 'PP-77098311',
    },
    {
      orderNumber: '0998',
      email: 'alex@example.com',
      placedOn: day(today, -45),
      items: [{ sku: 'VASE-BUD-ASH', quantity: 1 }],
      status: 'delivered',
      shippedOn: day(today, -43),
      deliveredOn: day(today, -40),
      carrier: 'Parcel Post',
      tracking: 'PP-76911540',
    },
  ];
}

export const POLICIES = {
  returns: `Unused items in their original packaging can be returned within ${RETURN_WINDOW_DAYS} days of delivery for a full refund to the original payment method. Items that arrived damaged or faulty can be returned in the same window whether or not they were used. We email a prepaid return label, so return shipping is free. Refunds are issued within 5 business days after the item arrives back with us.`,
  shipping:
    'Orders ship within 2 business days. Standard delivery takes 3 to 5 business days and is free on orders over $50; otherwise it costs $6.',
  care: 'Everything is dishwasher and microwave safe except the Bud Vase, which is hand wash only. Avoid sudden temperature changes, such as pouring boiling water into a cold mug.',
} as const;

/** Public, read-only tools: served by the shop's MCP server. */
export const CATALOG_TOOLS = [
  {
    name: 'search_products',
    description:
      'Search the catalog. Returns matching products with their SKU, price and whether they are in stock.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to match in the product name, such as "mug"' },
        color: { type: 'string', description: 'A color, such as "blue"' },
        maxPrice: { type: 'number', description: 'Highest price in USD' },
      },
    },
  },
  {
    name: 'get_product',
    description:
      'One product by SKU: description, price, stock level and restock date if sold out.',
    parameters: {
      type: 'object',
      properties: { sku: { type: 'string' } },
      required: ['sku'],
    },
  },
  {
    name: 'get_policy',
    description: 'The shop policy on returns, shipping or product care.',
    parameters: {
      type: 'object',
      properties: { topic: { type: 'string', enum: ['returns', 'shipping', 'care'] } },
      required: ['topic'],
    },
  },
];

/** Tools over customers' orders: function tools this server runs when the agent asks. */
export const ORDER_TOOLS = [
  {
    name: 'lookup_order',
    description:
      'An order by its number. The email the order was placed with is required and must match.',
    parameters: {
      type: 'object',
      properties: {
        orderNumber: { type: 'string' },
        email: { type: 'string' },
      },
      required: ['orderNumber', 'email'],
    },
  },
  {
    name: 'start_return',
    description:
      'Start a return for items of a delivered order, which refunds them. The customer is asked to approve it before it happens. Requires the order number, the email, the SKU, the quantity and the reason.',
    parameters: {
      type: 'object',
      properties: {
        orderNumber: { type: 'string' },
        email: { type: 'string' },
        sku: { type: 'string' },
        quantity: { type: 'integer', minimum: 1 },
        reason: { type: 'string' },
      },
      required: ['orderNumber', 'email', 'sku', 'quantity', 'reason'],
    },
  },
];

/** Tools that change something: the customer approves each call before it runs. */
export const NEEDS_APPROVAL = new Set(['start_return']);

export type TToolOutcome = { ok: true; output: unknown } | { ok: false; error: string };

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const sameEmail = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** Runs one tool call against the shop's data. Unknown tools and bad arguments are errors, not throws. */
export async function runTool(
  name: string,
  args: Record<string, unknown>,
  context: { today: Date; returns: IReturnStore; newId: () => string; callId?: string },
): Promise<TToolOutcome> {
  const products = catalog(context.today);
  const productOf = (sku: string) => products.find((product) => product.sku === sku.toUpperCase());
  const findOrder = (): IOrder | undefined => {
    const number = text(args.orderNumber).replace(/^#/, '');
    const email = text(args.email);
    if (!number || !email) return undefined;
    return orders(context.today).find(
      (order) => order.orderNumber === number && sameEmail(order.email, email),
    );
  };
  const brief = (product: IProduct) => ({
    sku: product.sku,
    name: product.name,
    color: product.color,
    price: product.price,
    inStock: product.stock > 0,
  });

  switch (name) {
    case 'search_products': {
      const query = text(args.query).toLowerCase();
      const color = text(args.color).toLowerCase();
      const maxPrice = typeof args.maxPrice === 'number' ? args.maxPrice : undefined;
      const words = query.split(/\s+/).filter(Boolean);
      const matches = products.filter(
        (product) =>
          words.every((word) =>
            `${product.name} ${product.color} ${product.sku}`
              .toLowerCase()
              .includes(word.replace(/s$/, '')),
          ) &&
          (!color || product.color === color) &&
          (maxPrice === undefined || product.price <= maxPrice),
      );
      return { ok: true, output: { products: matches.map(brief) } };
    }
    case 'get_product': {
      const product = productOf(text(args.sku));
      if (!product) return { ok: false, error: 'No product with that SKU.' };
      const { stock, restock, ...rest } = product;
      return {
        ok: true,
        output: { ...rest, inStock: stock > 0, stock, ...(restock ? { restock } : {}) },
      };
    }
    case 'lookup_order': {
      const order = findOrder();
      if (!order) return { ok: false, error: 'No order with that number for that email.' };
      const returnable = returnableUntil(order);
      return {
        ok: true,
        output: {
          ...order,
          email: undefined,
          items: order.items.map((item) => ({
            ...item,
            name: productOf(item.sku)?.name,
            color: productOf(item.sku)?.color,
            price: productOf(item.sku)?.price,
          })),
          ...(returnable ? { returnableUntil: returnable } : {}),
        },
      };
    }
    case 'get_policy': {
      const topic = text(args.topic) as keyof typeof POLICIES;
      if (!(topic in POLICIES))
        return { ok: false, error: 'Topics are returns, shipping or care.' };
      return { ok: true, output: { topic, policy: POLICIES[topic] } };
    }
    case 'start_return': {
      const order = findOrder();
      if (!order) return { ok: false, error: 'No order with that number for that email.' };
      const sku = text(args.sku).toUpperCase();
      const item = order.items.find((entry) => entry.sku === sku);
      if (!item) return { ok: false, error: `Order ${order.orderNumber} has no item ${sku}.` };
      const quantity = Number(args.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > item.quantity)
        return { ok: false, error: `The order has ${item.quantity} of that item.` };
      const until = returnableUntil(order);
      if (order.status !== 'delivered')
        return { ok: false, error: 'Only delivered orders can be returned.' };
      if (!until || until < day(context.today, 0))
        return {
          ok: false,
          error: `The ${RETURN_WINDOW_DAYS}-day return window for this order has ended.`,
        };
      const created = (entry: IReturn): TToolOutcome => ({
        ok: true,
        output: {
          status: 'created',
          approvedByCustomer: true,
          returnId: entry.returnId,
          refund: entry.refund,
          labelSentTo: maskEmail(order.email),
          refundTiming: 'within 5 business days after the item arrives',
        },
      });
      const existing = await context.returns.get(order.orderNumber, sku);
      // The same call again means its answer never reached the platform: the return it made stands.
      if (existing && context.callId !== undefined && existing.toolCallId === context.callId)
        return created(existing);
      if (existing)
        return {
          ok: false,
          error: `A return for this item already exists: ${existing.returnId}.`,
        };
      const entry: IReturn = {
        returnId: `RMA-${context.newId()}`,
        orderNumber: order.orderNumber,
        sku,
        quantity,
        reason: text(args.reason).slice(0, 300) || 'not given',
        refund: (productOf(sku)?.price ?? 0) * quantity,
        createdAt: context.today.toISOString(),
        ...(context.callId !== undefined ? { toolCallId: context.callId } : {}),
      };
      await context.returns.put(entry);
      return created(entry);
    }
    default:
      return { ok: false, error: `There is no tool named ${name}.` };
  }
}

function returnableUntil(order: IOrder): string | undefined {
  if (!order.deliveredOn) return undefined;
  return new Date(Date.parse(order.deliveredOn) + RETURN_WINDOW_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, 1)}***@${domain}`;
}

/** Short, human words for what a tool call is about to do, for the approval card. */
export function describeCall(name: string, args: Record<string, unknown>, today: Date): string {
  if (name === 'start_return') {
    const product = catalog(today).find((entry) => entry.sku === text(args.sku).toUpperCase());
    const label = product ? `${product.color} ${product.name}` : text(args.sku);
    const quantity = Number(args.quantity) || 1;
    const refund = product ? ` for a $${product.price * quantity} refund` : '';
    return `Return ${quantity} × ${label} from order ${text(args.orderNumber)}${refund}. Reason: ${text(args.reason) || 'not given'}.`;
  }
  return `${name}(${JSON.stringify(args)})`;
}

/** The sample customers the page offers, so a visitor can try the order tools. */
export function sampleCustomers(today: Date) {
  return orders(today).map((order) => ({
    orderNumber: order.orderNumber,
    email: order.email,
    status: order.status,
  }));
}
