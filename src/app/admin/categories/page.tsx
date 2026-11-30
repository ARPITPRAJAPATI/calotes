'use client'; // Flags this file as a client component to handle dashboard interface interactions, file uploads, and fetches

// Import state and lifecycle hooks
import { useState, useEffect } from 'react';
// Import UI vector graphics icons
import { Plus, Trash2, Upload, Edit, X } from 'lucide-react';
// Import hot toast notification triggers
import toast from 'react-hot-toast';
import ImageCropperModal from '@/components/ImageCropperModal';
import { compressImage } from '@/lib/clientImageCompressor';

// Category interface schema definitions
interface Category {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  image?: string;
}

export default function AdminCategoriesPage() {
  // Category form inputs states
  const [categories, setCategories] = useState<Category[]>([]); // Holds categories list
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [image, setImage] = useState('');
  
  // UI status spinners
  const [isUploading, setIsUploading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Image Cropper State
  const [cropperFile, setCropperFile] = useState<File | null>(null);
  const [isCropperOpen, setIsCropperOpen] = useState<boolean>(false);

  // Fetch categories list from backend API (no-store for instant admin updates)
  const fetchCategories = async () => {
    try {
      const res = await fetch('/api/categories', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok) setCategories(data);
    } catch {
      toast.error('Failed to load categories');
    }
  };

  useEffect(() => {
    fetchCategories();
  }, []);

  // Slug sanitizer helper
  const normalizeSlug = (val: string) =>
    val.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '');

  // Update slug state on changes to category name (converts spaces/special symbols to hyphens)
  const handleNameChange = (val: string) => {
    setName(val);
    if (!editingId) {
      setSlug(val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
    }
  };

  const startEdit = (cat: Category) => {
    setEditingId(cat._id);
    setName(cat.name);
    setSlug(cat.slug);
    setDescription(cat.description || '');
    setImage(cat.image || '');
  };

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setSlug('');
    setDescription('');
    setImage('');
  };

  // Intercept file selection and open Cropper
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCropperFile(file);
    setIsCropperOpen(true);
    e.target.value = '';
  };

  // Upload single category cover image (cropped or original) to Cloudinary via upload endpoint
  const handleCropComplete = async (fileToUpload: File) => {
    setIsCropperOpen(false);
    setCropperFile(null);
    setIsUploading(true);
    try {
      const compressed = await compressImage(fileToUpload);
      const formData = new FormData();
      formData.append('file', compressed);

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (res.ok) {
        setImage(data.url); // Set returned secure URL
        toast.success('Category image uploaded successfully!');
      } else {
        toast.error(data.error || 'Upload failed');
      }
    } catch {
      toast.error('Image upload failed');
    } finally {
      setIsUploading(false);
    }
  };

  // Post category creation or update payload to backend database api
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/(^-|-$)/g, '');
    if (!cleanName || !cleanSlug) {
      toast.error('Name and slug are required');
      return;
    }

    setIsSubmitting(true);
    try {
      const url = editingId ? `/api/categories/${editingId}` : '/api/categories';
      const method = editingId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          slug: cleanSlug,
          description: description.trim(),
          image,
        }),
      });
      const data = await res.json();

      if (res.ok) {
        toast.success(editingId ? 'Collection category updated!' : 'Collection category created!');
        resetForm();
        fetchCategories(); // Refresh categories list grid immediately
      } else {
        toast.error(data.error || `Failed to ${editingId ? 'update' : 'create'} category`);
      }
    } catch {
      toast.error('An error occurred');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Delete category from database using category ID
  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this category?')) return; // Display confirm safety popup

    try {
      const res = await fetch(`/api/categories/${id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok) {
        toast.success('Category deleted');
        if (editingId === id) resetForm();
        fetchCategories(); // Refresh categories list grid
      } else {
        toast.error(data.error || 'Failed to delete category');
      }
    } catch {
      toast.error('An error occurred');
    }
  };

  return (
    <div className="space-y-12">
      {/* Page Header title */}
      <div className="border-b border-border pb-4">
        <h1 className="text-4xl font-display font-black uppercase tracking-tighter">
          Collection Categories
        </h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-12">
        {/* Left column - Creation / Edit Form */}
        <div className="lg:col-span-1 space-y-6">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <h2 className="text-xs font-black uppercase tracking-[0.2em]">
              {editingId ? 'Edit Category' : 'Create Category'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-[10px] font-black uppercase tracking-widest text-muted hover:text-text flex items-center gap-1"
              >
                <X size={12} /> Cancel
              </button>
            )}
          </div>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1">
              <label className="text-[10px] font-black uppercase tracking-widest text-muted">Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)} // Slug generator
                placeholder="e.g., Heavyweight Hoodies"
                className="w-full bg-card border border-border px-4 py-3 text-xs font-bold tracking-widest focus:outline-none focus:border-text transition-colors"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-black uppercase tracking-widest text-muted">Slug</label>
              <input
                type="text"
                value={slug}
                onChange={(e) => setSlug(normalizeSlug(e.target.value))}
                placeholder="e.g., heavyweight-hoodies"
                className="w-full bg-card border border-border px-4 py-3 text-xs font-bold tracking-widest focus:outline-none focus:border-text transition-colors"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-black uppercase tracking-widest text-muted">Description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Brief description of the archive collection..."
                rows={3}
                className="w-full bg-card border border-border p-4 text-xs font-bold tracking-widest focus:outline-none focus:border-text transition-colors resize-none"
              />
            </div>

            {/* Banner cover image selection box */}
            <div className="space-y-2">
              <label className="text-[10px] font-black uppercase tracking-widest text-muted block">Cover Image</label>
              {image ? (
                <div className="relative group aspect-square w-full border border-border bg-white overflow-hidden">
                  <img src={image} alt="Preview" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setImage('')}
                    className="absolute inset-0 bg-black/60 flex items-center justify-center text-white opacity-0 group-hover:opacity-100 transition-opacity text-[10px] font-black uppercase tracking-widest"
                  >
                    Change Image
                  </button>
                </div>
              ) : (
                <label className="border border-dashed border-border aspect-square w-full flex flex-col items-center justify-center cursor-pointer hover:border-text transition-colors group">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif,image/*"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                  <Upload size={20} className="text-muted group-hover:text-text transition-colors mb-2 animate-bounce" />
                  <span className="text-[10px] font-black uppercase tracking-widest text-muted group-hover:text-text transition-colors">
                    {isUploading ? 'Uploading...' : 'Upload Image'}
                  </span>
                </label>
              )}
            </div>

            <button
              type="submit"
              disabled={isSubmitting || isUploading}
              className="w-full bg-text text-bg py-4 text-[10px] font-black uppercase tracking-widest hover:bg-bg-dark transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Plus size={14} />{' '}
              {isSubmitting
                ? editingId
                  ? 'Saving...'
                  : 'Adding...'
                : editingId
                  ? 'Save Changes'
                  : 'Add Category'}
            </button>
          </form>
        </div>

        {/* Right column - Categories Grid List */}
        <div className="lg:col-span-2 space-y-6">
          <h2 className="text-xs font-black uppercase tracking-[0.2em] border-b border-border pb-2">
            Active Categories ({categories.length})
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {categories.map((cat) => (
              <div key={cat._id} className="border border-border bg-card overflow-hidden flex flex-col justify-between group relative">
                {/* Category preview image header */}
                <div className="aspect-[21/9] w-full bg-bg relative overflow-hidden">
                  {cat.image ? (
                    <img
                      src={cat.image}
                      alt={cat.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[10px] font-black uppercase tracking-widest text-muted">
                      No Banner Asset
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
                  <div className="absolute bottom-3 left-3 text-white">
                    <span className="text-[9px] font-mono tracking-widest text-terracotta bg-black/40 px-1.5 py-0.5 rounded">
                      /{cat.slug}
                    </span>
                  </div>
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between">
                  <div>
                    <h3 className="font-display font-black text-sm uppercase tracking-tight">
                      {cat.name}
                    </h3>
                    {cat.description && (
                      <p className="text-[10px] text-muted line-clamp-2 mt-2 leading-relaxed font-semibold">
                        {cat.description}
                      </p>
                    )}
                  </div>
                  {/* Edit & Delete actions */}
                  <div className="absolute top-3 right-3 flex items-center gap-1.5 z-10">
                    <button
                      type="button"
                      onClick={() => startEdit(cat)}
                      className="bg-black/65 hover:bg-black text-white p-1.5 rounded transition-colors cursor-pointer"
                      title="Edit Category"
                    >
                      <Edit size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(cat._id)}
                      className="bg-black/65 hover:bg-accent-red text-white p-1.5 rounded transition-colors cursor-pointer"
                      title="Delete Category"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            ))}

            {/* Empty collection state box */}
            {categories.length === 0 && (
              <div className="col-span-full border border-dashed border-border p-12 text-center text-muted font-bold text-xs uppercase tracking-widest">
                No collection categories configured yet.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Image Cropper Modal */}
      <ImageCropperModal
        file={cropperFile}
        isOpen={isCropperOpen}
        onClose={() => {
          setIsCropperOpen(false);
          setCropperFile(null);
        }}
        onCropComplete={handleCropComplete}
        onSkipCrop={handleCropComplete}
        defaultAspectRatio={16 / 9}
        title="Crop Category Banner"
      />
    </div>
  );
}
