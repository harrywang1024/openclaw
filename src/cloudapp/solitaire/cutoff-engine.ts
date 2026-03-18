export type CutoffItemRequest = {
  itemId: string;
  productName: string;
  requestedQty: number;
};

export type CutoffOrderLine = {
  localOrderId: string;
  seqHint: number;
  buyerName: string;
  rawLine: string;
  items: CutoffItemRequest[];
};

export type ItemAvailability = {
  itemId: string;
  productName: string;
  availableQty: number;
};

export type LineItemAllocation = {
  itemId: string;
  productName: string;
  requestedQty: number;
  allocatedQty: number;
  missingQty: number;
};

export type LineAnnotation = {
  kind: "partial_fill";
  seqHint: number;
  itemId: string;
  productName: string;
  allocatedQty: number;
  missingQty: number;
  text: string;
};

export type ProductCutoffNotice = {
  itemId: string;
  productName: string;
  text: string;
};

export type LineShortfall = {
  localOrderId: string;
  seqHint: number;
  buyerName: string;
  rawLine: string;
  itemId: string;
  productName: string;
  requestedQty: number;
  allocatedQty: number;
  missingQty: number;
};

export type RecoveredShortfall = {
  seqHint: number;
  itemId: string;
  productName: string;
  previouslyMissingQty: number;
  recoveredQty: number;
};

export type CutoffEvaluation = {
  lineAllocations: Array<{
    localOrderId: string;
    seqHint: number;
    buyerName: string;
    rawLine: string;
    items: LineItemAllocation[];
  }>;
  shortfalls: LineShortfall[];
  recoveredShortfalls: RecoveredShortfall[];
  lineAnnotations: Record<string, LineAnnotation[]>;
  productCutoffNotices: Record<string, ProductCutoffNotice>;
};

export function evaluateCutoffState(input: {
  orders: CutoffOrderLine[];
  availability: ItemAvailability[];
  previousShortfalls?: LineShortfall[];
}): CutoffEvaluation {
  const remainingByItem = new Map<string, { productName: string; qty: number }>();
  for (const entry of input.availability) {
    remainingByItem.set(String(entry.itemId), {
      productName: String(entry.productName || "unknown"),
      qty: sanitizeQty(entry.availableQty),
    });
  }

  const lineAllocations: CutoffEvaluation["lineAllocations"] = [];
  const shortfalls: LineShortfall[] = [];
  const lineAnnotations: Record<string, LineAnnotation[]> = {};
  const productCutoffNotices: Record<string, ProductCutoffNotice> = {};

  const sortedOrders = [...input.orders].sort((a, b) => a.seqHint - b.seqHint);
  for (const order of sortedOrders) {
    const items: LineItemAllocation[] = [];
    for (const item of order.items) {
      const itemId = String(item.itemId);
      const requestedQty = sanitizeQty(item.requestedQty);
      const remaining = remainingByItem.get(itemId) ?? {
        productName: item.productName,
        qty: 0,
      };
      const allocatedQty = Math.min(requestedQty, remaining.qty);
      const missingQty = roundQty(requestedQty - allocatedQty);

      remainingByItem.set(itemId, {
        productName: remaining.productName || item.productName,
        qty: roundQty(remaining.qty - allocatedQty),
      });

      items.push({
        itemId,
        productName: item.productName,
        requestedQty,
        allocatedQty,
        missingQty,
      });

      if (missingQty > 0) {
        const annotation: LineAnnotation = {
          kind: "partial_fill",
          seqHint: order.seqHint,
          itemId,
          productName: item.productName,
          allocatedQty,
          missingQty,
          text: `（库存不足，锁定${formatQty(allocatedQty)}，${item.productName}截单）`,
        };
        lineAnnotations[String(order.seqHint)] ||= [];
        lineAnnotations[String(order.seqHint)].push(annotation);

        shortfalls.push({
          localOrderId: order.localOrderId,
          seqHint: order.seqHint,
          buyerName: order.buyerName,
          rawLine: order.rawLine,
          itemId,
          productName: item.productName,
          requestedQty,
          allocatedQty,
          missingQty,
        });

        if (!productCutoffNotices[itemId]) {
          productCutoffNotices[itemId] = {
            itemId,
            productName: item.productName,
            text: `🛑 ${item.productName} 库存不足，当前商品暂停继续接单；恢复后会优先补之前欠单。`,
          };
        }
      }
    }

    lineAllocations.push({
      localOrderId: order.localOrderId,
      seqHint: order.seqHint,
      buyerName: order.buyerName,
      rawLine: order.rawLine,
      items,
    });
  }

  return {
    lineAllocations,
    shortfalls,
    recoveredShortfalls: detectRecoveredShortfalls(input.previousShortfalls ?? [], shortfalls),
    lineAnnotations,
    productCutoffNotices,
  };
}

function detectRecoveredShortfalls(previous: LineShortfall[], current: LineShortfall[]): RecoveredShortfall[] {
  const currentMap = new Map<string, LineShortfall>();
  for (const item of current) {
    currentMap.set(shortfallKey(item), item);
  }

  const recovered: RecoveredShortfall[] = [];
  for (const prev of previous) {
    const next = currentMap.get(shortfallKey(prev));
    const nextMissing = next ? sanitizeQty(next.missingQty) : 0;
    const prevMissing = sanitizeQty(prev.missingQty);
    if (prevMissing > nextMissing) {
      recovered.push({
        seqHint: prev.seqHint,
        itemId: prev.itemId,
        productName: prev.productName,
        previouslyMissingQty: prevMissing,
        recoveredQty: roundQty(prevMissing - nextMissing),
      });
    }
  }
  return recovered.sort((a, b) => a.seqHint - b.seqHint || a.itemId.localeCompare(b.itemId));
}

function shortfallKey(item: { seqHint: number; itemId: string }): string {
  return `${item.seqHint}:${item.itemId}`;
}

function sanitizeQty(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return roundQty(num);
}

function roundQty(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function formatQty(value: number): string {
  const rounded = roundQty(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}
