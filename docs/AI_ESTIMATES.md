# AI food estimates

On the **Meals** page, *Estimate with AI* takes an amount (number of items,
ounces or grams) and a food, and returns calories, protein, carbs and fat with
the sources used. People review the numbers, then add them to their log or
edit them first.

## How it works

- The page sends the request to `/api/estimate` on this site. That endpoint is
  the small Cloudflare Worker in [`worker/index.js`](../worker/index.js); every
  other address is still served as a static file.
- The Worker checks the person is signed in (their Supabase session), then
  asks Claude (`claude-opus-5-5`, with web search) to look the food up,
  preferring USDA FoodData Central and brand or restaurant nutrition pages.
- Only sources that actually came back from the search are shown.

## Setup: add the Anthropic API key (required)

The key must never go in the website's code or this repository: anyone could
copy it from there. It is stored as a Cloudflare secret instead.

1. Create an API key at <https://platform.claude.com> (**API keys**). Add a
   payment method or credits, and consider a monthly spend limit.
2. In the Cloudflare dashboard open **Workers & Pages → macrofitness →
   Settings → Variables and Secrets → Add**.
3. Type **Secret**, name `ANTHROPIC_API_KEY`, paste the key, **Deploy**.

Until the secret exists, the page shows "AI estimates are not set up yet".

## Cost

Each estimate is one or a few Claude requests plus up to 4 web searches, so it
costs a few cents. Only signed-in users can use it; watch usage in the Claude
Console and set a spend limit there.
