# Food search (USDA FoodData Central)

On the **Meals** page, *Search foods* looks foods up in
[USDA FoodData Central](https://fdc.nal.usda.gov), the free official US
nutrition database. No AI is involved:

1. The person searches (e.g. "banana", "cooked white rice", "Big Mac").
2. They pick the right food from the list. Generic foods come first, then
   branded and restaurant items.
3. They choose an amount: a serving size USDA lists for that food (e.g.
   "medium", "cup", "1 sandwich"), ounces or grams. The page scales USDA's
   values per 100 g to that amount.
4. **Add to log**, or **Edit before adding** to adjust the numbers first.

Each food links to its USDA page as the source.

## How it works

The page calls `/api/foods/search` and `/api/foods/<id>` on this site. They
are handled by the small Cloudflare Worker in
[`worker/index.js`](../worker/index.js), which passes the request on to USDA
with the site's key. That keeps the key out of the website's code. Only
signed-in users can search. Every other address is still served as a static
file.

## Setup: free USDA API key (required)

1. Get a free key at <https://fdc.nal.usda.gov/api-key-signup>. It is emailed
   to you straight away.
2. In the Cloudflare dashboard open **Workers & Pages → macrofitness →
   Settings → Variables and Secrets → Add**.
3. Type **Secret**, name `USDA_API_KEY`, paste the key, **Deploy**.

Without it the site uses USDA's shared `DEMO_KEY`, which allows only about
30 searches an hour and is often already used up. The free key allows 1,000
requests an hour, and each food logged uses about three.
