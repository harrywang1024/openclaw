export type ProvisionalOrderItem = {
  group_buy_item_id: string;
  product_name: string;
  quantity: number;
  variant_name?: string;
  product_code?: string;
};

export type ProvisionalOrder = {
  local_order_id: string;
  seq_hint: number;
  buyer_name: string;
  buyer_name_normalized: string;
  quantity: number;
  raw_line: string;
  normalized_line: string;
  status: string;
  match_confidence: string;
  items?: ProvisionalOrderItem[];
  is_pin?: boolean;
};

export type ProvisionalPayload = {
  version: number;
  snapshot_hash: string;
  orders: ProvisionalOrder[];
};

export type GroupBuyLookup = {
  id: string;
  code: string;
  group_buy_items: Array<{
    id: string;
    product_code?: string;
    product_name?: string;
    product_aliases?: string[];
    product_group_price?: string | number;
    product_leader_price?: string | number;
    product?: {
      code?: string;
      name?: string;
      group_price?: string | number;
      aliases?: string[];
      product_variants?: Array<{
        name?: string;
        sub_unit?: string;
        sub_qty?: number;
        unit?: string;
        effective_group_price?: string | number;
        group_price?: string | number;
      }>;
    };
  }>;
};
