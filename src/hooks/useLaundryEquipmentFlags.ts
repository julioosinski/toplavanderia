import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useLaundry } from '@/hooks/useLaundry';

export interface LaundryEquipmentFlags {
  hasCoffee: boolean;
  hasMassage: boolean;
}

/**
 * Indica se a lavanderia selecionada tem máquinas do tipo café ou poltrona cadastradas.
 */
export function useLaundryEquipmentFlags() {
  const { currentLaundry, isSuperAdmin, isViewingAllLaundries } = useLaundry();
  const laundryId = currentLaundry?.id;
  const enabled = Boolean(laundryId) && !(isSuperAdmin && isViewingAllLaundries);

  const query = useQuery({
    queryKey: ['laundry-equipment-flags', laundryId],
    enabled,
    queryFn: async (): Promise<LaundryEquipmentFlags> => {
      const { data, error } = await supabase
        .from('machines')
        .select('type')
        .eq('laundry_id', laundryId! as string)
        .in('type', ['coffee', 'massage']);

      if (error) throw error;

      const types = new Set((data ?? []).map((row) => row.type));
      return {
        hasCoffee: types.has('coffee'),
        hasMassage: types.has('massage'),
      };
    },
    staleTime: 45_000,
  });

  const flags: LaundryEquipmentFlags = query.data ?? {
    hasCoffee: false,
    hasMassage: false,
  };

  return {
    ...flags,
    isLoading: query.isLoading && enabled,
    refetch: query.refetch,
  };
}