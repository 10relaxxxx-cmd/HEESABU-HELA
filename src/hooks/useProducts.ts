import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import type { EntityId, Product, ProductCategory } from '@/lib/types'

export function useProducts(branchId?: EntityId | null) {
  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<ProductCategory[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const sequence = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++sequence.current
    setLoading(true)
    try {
      const [prods, cats] = await Promise.all([
        api.get<Product[]>(branchId == null ? '/products' : `/products?branchId=${encodeURIComponent(branchId)}`),
        api.get<ProductCategory[]>('/categories'),
      ])
      if (current !== sequence.current) return
      setProducts(prods)
      setCategories(cats)
      setError(null)
    } catch (err) {
      if (current !== sequence.current) return
      setError(err instanceof Error ? err.message : 'Could not load products.')
    } finally {
      if (current === sequence.current) setLoading(false)
    }
  }, [branchId])

  useEffect(() => { refresh(); return () => { sequence.current++ } }, [refresh])

  return { products, categories, loading, error, refresh }
}

export async function generateSKU(): Promise<string> {
  const { sku } = await api.post<{ sku: string }>('/products/generate-sku')
  return sku
}

export async function createCategory(name: string) {
  return api.post<ProductCategory>('/categories', { name })
}

export async function updateCategory(id: number, name: string, description: string | null) {
  return api.put<ProductCategory>(`/categories/${id}`, { name, description })
}

export async function deleteCategory(id: number) {
  await api.del(`/categories/${id}`)
}

export interface ProductInput {
  name: string
  sku: string
  barcode?: string | null
  description?: string | null
  category_id?: number | null
  supplier_id?: number | null
  cost_price: number
  selling_price: number
  min_stock_level: number
  unit: string
  tax_rate: number
  image_url?: string | null
  is_active: boolean
}

export async function createProduct(input: ProductInput) {
  return api.post<Product>('/products', input)
}

export async function updateProduct(id: number, input: Partial<ProductInput>) {
  return api.put<Product>(`/products/${id}`, input)
}

export async function archiveProduct(id: number) {
  await api.post(`/products/${id}/archive`)
}

export async function restoreProduct(id: number) {
  await api.post(`/products/${id}/restore`)
}
