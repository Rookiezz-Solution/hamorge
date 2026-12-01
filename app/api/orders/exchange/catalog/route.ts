import { NextResponse } from 'next/server';
import { getProducts, getProductVariations, buildSizeAvailability, SIZES } from '@/lib/wp';

// The products a customer can pick from when exchanging: every published product with
// its price and which sizes are currently in stock. Public storefront data only.
export async function GET() {
  try {
    const products = (await getProducts({ per_page: '50', status: 'publish' })) as {
      id: number; name: string; price: string; type: string; stock_status: string;
      images?: { src: string }[];
    }[];

    const list = await Promise.all(
      products
        .filter(p => p.stock_status !== 'outofstock')
        .map(async p => {
          let sizes: { size: string; inStock: boolean }[] = [];
          if (p.type === 'variable') {
            const availability = buildSizeAvailability(await getProductVariations(p.id));
            sizes = SIZES.map(size => ({ size, inStock: availability[size] }));
          }
          return { id: p.id, name: p.name, price: parseFloat(p.price) || 0, image: p.images?.[0]?.src ?? null, sizes };
        }),
    );

    return NextResponse.json(list.filter(p => p.price > 0 && (p.sizes.length === 0 || p.sizes.some(s => s.inStock))));
  } catch {
    return NextResponse.json({ error: 'Could not load products.' }, { status: 502 });
  }
}
