import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import connectDB from '@/lib/db';
import Category from '@/models/Category';
import Product from '@/models/Product';
import { auth } from '@/auth';
import { CategoryInputSchema } from '@/lib/validations';
import { isValidObjectId } from '@/lib/sanitize';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PUT(req: Request, { params }: RouteParams) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    if (!isValidObjectId(id)) {
      return NextResponse.json({ error: 'Invalid category ID' }, { status: 400 });
    }

    await connectDB();
    const body = await req.json();
    const parsed = CategoryInputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid category data' },
        { status: 400 }
      );
    }

    const { name, slug, description, image, parent } = parsed.data;
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const duplicate = await Category.findOne({
      _id: { $ne: id },
      $or: [
        { slug },
        { name: { $regex: new RegExp(`^${escapedName}$`, 'i') } },
      ],
    }).lean();

    if (duplicate) {
      return NextResponse.json(
        { error: 'Another category with this name or slug already exists' },
        { status: 409 }
      );
    }

    const updated = await Category.findByIdAndUpdate(
      id,
      { name, slug, description, image, parent: parent || null },
      { new: true }
    ).lean();

    if (!updated) {
      return NextResponse.json({ error: 'Category not found' }, { status: 404 });
    }

    revalidatePath('/', 'page');
    revalidatePath('/shop', 'page');

    return NextResponse.json(updated);
  } catch (error: any) {
    console.error('Category update failed:', error);
    return NextResponse.json({ error: 'Failed to update category' }, { status: 500 });
  }
}

export async function DELETE(req: Request, { params }: RouteParams) {
  try {
    const session = await auth();
    if (!session?.user || (session.user as any).role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    if (!isValidObjectId(id)) {
      return NextResponse.json({ error: 'Invalid category ID' }, { status: 400 });
    }

    await connectDB();

    const assignedCount = await Product.countDocuments({ category: id });
    if (assignedCount > 0) {
      return NextResponse.json(
        {
          error: `Cannot delete category: ${assignedCount} product${assignedCount === 1 ? ' is' : 's are'} assigned to it. Edit the category instead or reassign those products first.`,
        },
        { status: 409 }
      );
    }

    const deletedCategory = await Category.findByIdAndDelete(id);
    if (!deletedCategory) {
      return NextResponse.json({ error: 'Category not found' }, { status: 404 });
    }

    revalidatePath('/', 'page');
    revalidatePath('/shop', 'page');

    return NextResponse.json({ success: true, message: 'Category deleted successfully' });
  } catch (error: any) {
    console.error('Category deletion failed:', error);
    return NextResponse.json({ error: 'Failed to delete category' }, { status: 500 });
  }
}


