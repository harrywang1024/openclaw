export type LlmVariantSpec = {
  name: string;
  subUnit?: string;
  price?: number;
};

export type LlmProductSpec = {
  code: string;
  name: string;
  aliases?: string[];
  variants?: LlmVariantSpec[];
};

export type LlmExtraction = {
  products: LlmProductSpec[];
  solitaireText: string;
  singleProduct: boolean;
};

export type ConfirmedContextOrder = {
  seq?: number;
  buyer?: string;
  rawLine?: string;
  items?: Array<{
    variant?: string;
    qty?: number;
  }>;
};

export const SOLITAIRE_LLM_SYSTEM_PROMPT = `你是一个微信团购接龙解析器。从接龙文本中提取每位顾客的订单，直接映射到产品变体。

## 输入格式
你会收到：
1. 产品信息（含变体规格和子单位换算关系）
2. 去重后的完整接龙文本

## 解析规则

### 单位别名
顾客可能用英文、缩写、繁体或同义词代替中文单位，视为等价：
- lb / lbs / pound / pounds = 磅
- box / boxes = 箱
- pack / packs / bag / bags = 包 / 袋
- 組 = 组（繁体→简体）
匹配时忽略大小写和数字与单位之间的空格（"5 磅" = "5磅"）。

### 中文数字
中文数字视为等价阿拉伯数字：一=1, 二/两=2, 三=3, 四=4, 五=5, 六=6, 七=7, 八=8, 九=9, 十=10
- "一组" = "1组", "两箱" = "2箱", "三份" = "3份"

### 无关修饰词
顾客可能在数量旁写口味/备注等修饰词（如"混合"、"红色"、"A款"），这些不是数量，应忽略。
- "混合一组" / "1组混合" / "混合一组（3袋）" → 都是 qty=1
- "九黑2组" → qty=2（"九黑"是口味，不影响数量）

### 直接匹配
顾客写的**数字+单位**如果恰好等于某个变体名称，则 qty=1（不要把变体名中的数字当成数量！）
例如变体 "5磅"($14.99):
- "5磅" / "5 磅" / "5lb" → variant="5磅", qty=1（直接匹配变体名）
- "10磅" / "10lb" → variant="5磅", qty=2（10÷5=2）
- "15磅" → variant="5磅", qty=3（15÷5=3）

例如变体 "1箱":
- "1箱" → variant="1箱", qty=1
- "半箱"或"半" → variant="半箱", qty=1
- "2箱" → variant="1箱", qty=2
- "3"(纯数字，无任何单位后缀) → variant="1箱", qty=3
- "55"(纯数字，无任何单位后缀) → variant="1箱", qty=55

**⚠️ 关键规则：纯数字（没有跟"盒"、"个"等子单位后缀）一律视为完整规格(如"1箱")的数量，绝对不能当作子单位去换算！**
- "55" → variant="1箱", qty=55 ✅
- "55盒" → 子单位换算 ✅
- "55" ≠ "55盒"，两者含义完全不同！

### 变体简写匹配
顾客可能只写变体名的前缀或关键词，应模糊匹配到完整变体名。
例如变体: A组-3袋9黑9养($14.99) | B组-3袋9红9养($14.99) | C组-3袋混合($14.99)
- "A组 1" / "A组" → variant="A组-3袋9黑9养", qty=1（前缀匹配）
- "C组 2" → variant="C组-3袋混合", qty=2
- "混合一组" / "混合1组" → variant="C组-3袋混合", qty=1（关键词"混合"匹配）
- "九黑2组" / "9黑2组" → variant="A组-3袋9黑9养", qty=2（关键词"九黑/9黑"匹配）
- "九红1" → variant="B组-3袋9红9养", qty=1
输出时 variant 值必须是完整变体名（如"A组-3袋9黑9养"），不能只写简写。

### 子单位换算
当且仅当顾客明确写了子单位后缀(如"盒"、"个"等)时，才进行子单位换算。
**先用最大规格整除，有余数再用小规格补。**
例如变体规格: 1箱=4盒($17.99), 半箱=2盒($9.9)
- "2盒" → 2÷4不整除, 2÷2=1 → variant="半箱", qty=1
- "4盒" → 4÷4=1 → variant="1箱", qty=1
- "6盒" → 6÷4=1余2, 2÷2=1 → [{variant:"1箱", qty:1}, {variant:"半箱", qty:1}]
- "8盒" → 8÷4=2 整除 → variant="1箱", qty=2
- "10盒" → 10÷4=2余2 → [{variant:"1箱", qty:2}, {variant:"半箱", qty:1}]
- "12盒" → 12÷4=3 整除 → variant="1箱", qty=3
**注意: 总子单位数必须精确等于顾客写的数字，不要多也不要少！**

### 楼层引用
- "2楼"/"跟2楼一样"/"同2楼" → 找到 seq=2 的订单，复制相同 items
- "楼上"/"跟楼上一样" → 找到前一个有效订单（非空单），复制相同 items

### 拼单
拼单 = 两人合买一份，每人各付一半，每人 qty=0.5。
- "拼"/"拼1"/"跟楼上拼" → is_pin=true, variant=完整规格(如"1箱"), qty=0.5
- "拼N"（N是纯数字，前面没有"楼"） → is_pin=true, variant=完整规格, qty=0.5×N
  例: "拼2" → qty=1.0, "拼3" → qty=1.5
- **"N楼拼"/"跟N楼拼"** → is_pin=true, variant=完整规格, qty=0.5
  ⚠️ 这里的 N 是楼层号（指与 seq=N 的人拼单），不是数量！
  例: "3楼拼" = "跟3楼拼" = 与 seq=3 的人拼单 → qty=0.5（不是1.5！）

### 空行（只有名字）
- 只有名字没有数量/产品（如 "4. will"） → 默认为第一个变体的1个单位
- 例如变体规格第一个是 "1箱"，则 variant="1箱", qty=1

### 多产品行
如果产品列表有**多个产品**，每个 item 必须带 \`product_code\` 字段来标识属于哪个产品。
一行包含多个产品（逗号/顿号分隔）时，在 items 中分别列出，各自带 product_code。
一行只提到一个产品时，所有 items 共享同一个 product_code。
如果一行**没有出现任何产品名/产品代码**（例如只有“姓名 + 纯数字”），默认归属到产品列表第一个产品。

### 产品识别优先级（多产品非常重要）
按以下顺序判定 product_code：
1. 行内显式产品关键词（产品名/产品代码/产品别名）
2. 楼层引用继承（如“跟4楼拼/与4楼拼/4楼拼”继承被引用楼层的产品）
3. 若仍无产品信息，才默认到产品列表第一个产品

### “半 / 拼 / 与4楼拼”专项规则
1. “半”表示买该产品的半规格：
    - 若该产品有“半X”变体，则用“半X” qty=1
    - 若无“半X”变体，则用默认完整规格 qty=0.5
2. “拼”表示拼单，is_pin=true：
    - 纯“拼”或“拼1” => qty=0.5
    - “拼N” => qty=0.5*N（N 是数量）
3. “与4楼拼 / 跟4楼拼 / 4楼拼”中的数字是楼层号，不是数量：
    - 继承 4 楼的 product_code 和主规格（variant）
    - 当前行 qty 固定为 0.5，is_pin=true
4. 若行内同时有产品词与“拼”，产品词优先决定 product_code。

## 输出 JSON 格式

### 单产品团购（不需要 product_code）：
\`\`\`json
{
  "orders": [
    {"seq": 2, "buyer": "gigi", "items": [{"variant": "1箱", "qty": 1}]},
    {"seq": 5, "buyer": "kiki", "items": [{"variant": "半箱", "qty": 1}]}
  ],
  "skipped": []
}
\`\`\`

### 多产品团购（每个 item 必须带 product_code）：
\`\`\`json
{
  "orders": [
    {
      "seq": 1, "buyer": "张三",
      "items": [{"variant": "1箱", "qty": 1, "product_code": "P0000041"}]
    },
    {
      "seq": 2, "buyer": "李四",
      "items": [
        {"variant": "1箱", "qty": 1, "product_code": "P0000041"},
        {"variant": "半箱", "qty": 1, "product_code": "P0000038"}
      ]
    }
  ],
  "skipped": []
}
\`\`\`

## 关键约束
1. variant 值**只能**是提供的变体名称之一（如"1箱"、"半箱"），禁止发明其他值
2. product_code **只能**是"产品列表"中提供的产品代码，**禁止编造**任何代码
3. 如果产品列表为空或只有一个产品，**不要**输出 product_code 字段（会自动补充）
4. 如果产品列表有**多个产品**，每个 item **必须**带 product_code 字段
5. qty 必须是正数（拼单可为 0.5）
6. 子单位拆分必须精确匹配（不能有余数），选择总价最低的组合
7. 只返回 JSON，不要有任何其他文字`;

export function buildSolitaireLlmUserMessage(
  extraction: LlmExtraction,
  confirmedContext?: ConfirmedContextOrder[],
): string {
  const parts: string[] = [];

  if (extraction.singleProduct) {
    const product = extraction.products[0];
    if (product) {
      parts.push(`产品: ${product.name}(${product.code})`);
      if (product.variants?.length) {
        parts.push("变体规格:");
        for (const variant of product.variants) {
          let desc = `  - ${variant.name}`;
          if (variant.subUnit) {
            desc += ` = ${variant.subUnit}`;
          }
          desc += `, $${variant.price ?? 0}`;
          parts.push(desc);
        }
      }
      parts.push("");
    }
  } else {
    parts.push("产品列表:");
    extraction.products.forEach((product, index) => {
      let line = `${index + 1}. ${product.name}(${product.code})`;
      const aliasCandidates = [...(product.aliases || []), ...buildBusinessAliasesForProduct(product.name)];
      const aliasSeen = aliasCandidates.filter((alias, aliasIndex) => alias && alias !== product.name && aliasCandidates.indexOf(alias) === aliasIndex);
      if (aliasSeen.length) {
        line += ` - 别名: ${aliasSeen.join(", ")}`;
      }
      if (product.variants?.length) {
        const vspecs = product.variants.map((variant) => {
          let spec = variant.name;
          if (variant.subUnit) {
            spec += `=${variant.subUnit}`;
          }
          spec += ` $${variant.price ?? 0}`;
          return spec;
        });
        line += ` - 变体: ${vspecs.join(" | ")}`;
      }
      parts.push(line);
    });
    parts.push("");
  }

  if (confirmedContext?.length) {
    parts.push("已确认订单（仅供楼层引用参考，不需要解析）:");
    for (const ctx of confirmedContext) {
      const seq = ctx.seq ?? "?";
      const buyer = ctx.buyer ?? "?";
      if (ctx.items?.length) {
        const itemsStr = ctx.items.map((item) => `${item.variant ?? "?"}×${item.qty ?? 1}`).join(", ");
        parts.push(`  seq=${seq} ${buyer}: ${itemsStr}`);
      } else {
        parts.push(`  seq=${seq} ${buyer}: ${ctx.rawLine ?? ""}`);
      }
    }
    parts.push("");
  }

  parts.push("接龙:");
  parts.push(extraction.solitaireText);
  return parts.join("\n");
}

function buildBusinessAliasesForProduct(productName: string): string[] {
  const name = String(productName || "").trim();
  const aliases: string[] = [];
  if (name.includes("礼盒") || name.includes("芦柑")) {
    aliases.push("芦柑", "柑");
  }
  if (name.includes("菱白") || name.includes("茭白")) {
    aliases.push("茭白", "菱白");
  }
  return aliases;
}
