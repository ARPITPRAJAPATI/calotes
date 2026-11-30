import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import connectDB from '@/lib/db';
import Category from '@/models/Category';
import { auth } from '@/auth';
import { CategoryInputSchema } from '@/lib/validations';

// GET categories API route: queries all category records sorted alphabetically by name
export async function GET() {
  try {
    await connectDB();
    const categories = await Category.find().populate('parent').sort('name').lean();
    return NextResponse.json(categories, {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error: any) {
    console.error('Categories fetch failed:', error);
    return NextResponse.json({ error: 'Failed to fetch categories' }, { status: 500 });
  }
}

// POST categories API route: creates a new category record (Admin protected)
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectDB();
    const body = await req.json();
    const parsed = CategoryInputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Name and slug are required' },
        { status: 400 }
      );
    }

    const { name, slug, description, image, parent } = parsed.data;
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const existing = await Category.findOne({
      $or: [
        { slug },
        { name: { $regex: new RegExp(`^${escapedName}$`, 'i') } },
      ],
    }).lean();

    if (existing) {
      return NextResponse.json(
        { error: 'A category with this name or slug already exists' },
        { status: 409 }
      );
    }

    const category = await Category.create({
      name,
      slug,
      description,
      image,
      parent: parent || null,
    });

    revalidatePath('/', 'page');
    revalidatePath('/shop', 'page');

    return NextResponse.json(category.toObject(), { status: 201 });
  } catch (error: any) {
    console.error('Category creation failed:', error);
    return NextResponse.json({ error: 'Failed to create category' }, { status: 500 });
  }
}


