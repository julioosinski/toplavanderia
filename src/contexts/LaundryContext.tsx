import { useCallback, useState, useEffect, useRef, ReactNode } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Laundry, AppRole, ADMIN_PANEL_ROLES, ROLE_PRIORITY } from '@/types/laundry';
import { LaundryContext } from '@/contexts/LaundryContextValue';

const debugLaundry = (...args: unknown[]) => {
  if (import.meta.env.DEV) console.log(...args);
};
import { useToast } from '@/hooks/use-toast';
import { useQueryClient } from '@tanstack/react-query';
import { nativeStorage, getItemWithTimeout } from '@/utils/nativeStorage';

export const LaundryProvider = ({ children }: { children: ReactNode }) => {
  const [currentLaundry, setCurrentLaundry] = useState<Laundry | null>(null);
  const [userRole, setUserRole] = useState<AppRole | null>(null);
  const [laundries, setLaundries] = useState<Laundry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isViewingAllLaundries, setIsViewingAllLaundries] = useState(false);
  const [panelAccessDenied, setPanelAccessDenied] = useState(false);
  const [authorizedLaundryIds, setAuthorizedLaundryIds] = useState<string[]>([]);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const isSuperAdmin = userRole === 'super_admin';
  const isOwner = userRole === 'admin' || isSuperAdmin;
  const isManager = userRole === 'manager';
  const isAdmin = isOwner || isManager;
  const isOperator = userRole === 'operator' || isAdmin;
  const canManageUsers = isAdmin;
  const requiresReleasePermission = userRole === 'manager' || userRole === 'operator';

  const fetchUserRoles = useCallback(async (userId: string) => {
    const { data, error } = await supabase
      .from('user_roles')
      .select('role, laundry_id')
      .eq('user_id', userId)
      .order('role', { ascending: false });

    if (error) {
      console.error('Error fetching user role:', error);
      return null;
    }

    return data || [];
  }, []);

  const selectUserRole = useCallback((roles: { role: AppRole; laundry_id: string | null }[], preferredLaundryId?: string | null) => {
    if (roles.length === 0) return null;

    // Se usuário tem role super_admin, sempre priorizar
    const superAdminRole = roles.find(r => r.role === 'super_admin');
    if (superAdminRole) {
      return superAdminRole;
    }

    const byPriority = [...roles].sort(
      (a, b) => ROLE_PRIORITY.indexOf(a.role) - ROLE_PRIORITY.indexOf(b.role)
    );

    // Se existe lavanderia já selecionada, usar o papel daquela lavanderia.
    // Isso evita que um admin de uma unidade seja tratado como admin em outra onde é operador.
    if (preferredLaundryId && preferredLaundryId !== 'all') {
      const preferredRole = byPriority.find(r => r.laundry_id === preferredLaundryId);
      if (preferredRole) return preferredRole;
    }

    const roleWithLaundry = byPriority.find(r => r.laundry_id !== null);
    if (roleWithLaundry) {
      return roleWithLaundry;
    }

    return byPriority[0];
  }, []);

  const fetchAccessibleLaundries = useCallback(async () => {
    const { data, error } = await supabase
      .from('laundries')
      .select('*')
      .eq('is_active', true)
      .order('name');

    if (error) {
      console.error('Error fetching accessible laundries:', error);
      return [];
    }
    return (data || []) as Laundry[];
  }, []);

  const fetchLaundries = useCallback(async () => {
    const { data, error } = await supabase
      .from('laundries')
      .select('*')
      .eq('is_active', true)
      .order('name');

    if (error) {
      console.error('Error fetching laundries:', error);
      toast({
        title: "Erro ao carregar lavanderias",
        description: error.message,
        variant: "destructive",
      });
      return [];
    }

    return data || [];
  }, [toast]);

  const fetchCurrentLaundry = useCallback(async (laundryId: string) => {
    const { data, error } = await supabase
      .from('laundries')
      .select('*')
      .eq('id', laundryId)
      .single();

    if (!error && data) {
      return data;
    }

    const { data: publicData, error: publicError } = await supabase
      .rpc('get_laundry_by_id', { _laundry_id: laundryId })
      .single();

    if (publicError) {
      console.error('Error fetching laundry:', error || publicError);
      return null;
    }

    return publicData
      ? { ...publicData, is_active: true, created_at: null, updated_at: null } as Laundry
      : null;
  }, []);

  const refreshLaundries = useCallback(async () => {
    const laundriesList = await fetchLaundries();
    setLaundries(laundriesList);
  }, [fetchLaundries]);

  const switchLaundry = useCallback(async (laundryId: string) => {
    const laundry = await fetchCurrentLaundry(laundryId);
    if (laundry) {
      setIsViewingAllLaundries(false);
      setCurrentLaundry(laundry);
      await nativeStorage.setItem('selectedLaundryId', laundryId);
      queryClient.invalidateQueries();
      toast({
        title: 'Lavanderia alterada',
        description: `Agora você está gerenciando: ${laundry.name}`,
      });
    }
  }, [fetchCurrentLaundry, queryClient, toast]);

  const switchToAllLaundries = useCallback(async () => {
    await nativeStorage.setItem('selectedLaundryId', 'all');
    setIsViewingAllLaundries(true);
    queryClient.invalidateQueries();
    toast({
      title: 'Visão consolidada',
      description: 'Dashboard e relatórios globais. Para editar máquinas ou configurações, escolha uma lavanderia no menu.',
    });
  }, [queryClient, toast]);

  const initializingRef = useRef(false);

  const initializeLaundryContext = useCallback(async () => {
    if (initializingRef.current) {
      debugLaundry('[LaundryContext] Inicialização já em andamento, ignorando chamada duplicada');
      return;
    }
    initializingRef.current = true;

    try {
      debugLaundry('[LaundryContext] Iniciando inicialização...');
      setLoading(true);
      setError(null);
      setPanelAccessDenied(false);
      
      let user = null;
      try {
        const authPromise = supabase.auth.getUser();
        const timeoutPromise = new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error('auth_timeout')), 3000)
        );
        const result = await Promise.race([authPromise, timeoutPromise]) as Awaited<ReturnType<typeof supabase.auth.getUser>>;
        if (result && !result.error) user = result.data.user;
      } catch (networkError) {
        console.warn('[LaundryContext] Auth check falhou (rede/timeout) - modo totem será verificado');
      }
      debugLaundry('[LaundryContext] Usuário obtido:', user?.id);

      if (!user) {
        setIsViewingAllLaundries(false);
        debugLaundry('[LaundryContext] Nenhum usuário autenticado - verificando modo totem...');
        
        // Modo totem: verificar se há lavanderia salva no storage nativo (ou localStorage).
        // getItem sem timeout pode nunca resolver no WebView → laundryLoading infinito.
        const totemLaundryId = await getItemWithTimeout('totem_laundry_id', 3000);
        if (totemLaundryId) {
          debugLaundry('[LaundryContext] Modo totem: carregando lavanderia', totemLaundryId);
          const laundry = await Promise.race([
            fetchCurrentLaundry(totemLaundryId),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 15000)),
          ]);
          if (laundry) {
            setCurrentLaundry(laundry);
            setLaundries([laundry]);
            debugLaundry('[LaundryContext] Modo totem: lavanderia carregada -', laundry.name);
          } else {
            console.warn('[LaundryContext] Modo totem: lavanderia não encontrada, limpando storage');
            await Promise.race([
              nativeStorage.removeItem('totem_laundry_id'),
              new Promise<void>((r) => setTimeout(r, 4000)),
            ]);
          }
        }
        
        setLoading(false);
        setError(null);
        return;
      }

      const savedLaundryId = await getItemWithTimeout('selectedLaundryId', 3000);
      debugLaundry('[LaundryContext] Buscando role do usuário...');
      const userRoles = await fetchUserRoles(user.id);
      const roleData = selectUserRole(userRoles as { role: AppRole; laundry_id: string | null }[], savedLaundryId);
      debugLaundry('[LaundryContext] Role encontrada:', roleData);

      const laundryIds = [
        ...new Set(
          (userRoles ?? [])
            .map((r) => r.laundry_id)
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
        ),
      ];
      setAuthorizedLaundryIds(laundryIds);

      if (!roleData) {
        setLoading(false);
        setError('Você não tem permissão para acessar o painel administrativo. Entre em contato com o administrador.');
        return;
      }

      setUserRole(roleData.role);

      if (!ADMIN_PANEL_ROLES.includes(roleData.role as AppRole)) {
        setPanelAccessDenied(true);
        setCurrentLaundry(null);
        setLaundries([]);
        setIsViewingAllLaundries(false);
        setLoading(false);
        setError(null);
        return;
      }

      // Se super_admin, buscar todas as lavanderias
      if (roleData.role === 'super_admin') {
        debugLaundry('[LaundryContext] Super admin - buscando todas as lavanderias...');
        const laundriesList = await fetchLaundries();
        debugLaundry('[LaundryContext] Lavanderias encontradas:', laundriesList.length);
        
        if (laundriesList.length === 0) {
          throw new Error('Nenhuma lavanderia cadastrada no sistema.');
        }
        
        setLaundries(laundriesList);

        if (savedLaundryId === 'all') {
          setIsViewingAllLaundries(true);
          if (laundriesList[0]) {
            const first = await fetchCurrentLaundry(laundriesList[0].id);
            if (first) setCurrentLaundry(first);
          }
        } else if (savedLaundryId && laundriesList.find((l) => l.id === savedLaundryId)) {
          setIsViewingAllLaundries(false);
          const laundry = await fetchCurrentLaundry(savedLaundryId);
          if (laundry) setCurrentLaundry(laundry);
        } else if (laundriesList.length > 0) {
          setIsViewingAllLaundries(false);
          setCurrentLaundry(laundriesList[0]);
        }
      }
      else {
        setIsViewingAllLaundries(false);
        debugLaundry('[LaundryContext] Buscando lavanderias autorizadas...');
        const accessible = await fetchAccessibleLaundries();
        debugLaundry('[LaundryContext] Lavanderias autorizadas:', accessible.length);

        if (accessible.length === 0) {
          throw new Error(
            'Nenhuma lavanderia vinculada à sua conta. Peça ao administrador da plataforma para autorizar o acesso.'
          );
        }

        setLaundries(accessible);

        const savedValid =
          savedLaundryId &&
          savedLaundryId !== 'all' &&
          accessible.find((l) => l.id === savedLaundryId);

        if (savedValid) {
          const laundry = await fetchCurrentLaundry(savedLaundryId);
          if (laundry) {
            setCurrentLaundry(laundry);
            const scoped = selectUserRole(
              userRoles as { role: AppRole; laundry_id: string | null }[],
              savedLaundryId
            );
            if (scoped) setUserRole(scoped.role);
          } else {
            setCurrentLaundry(accessible[0]);
          }
        } else {
          setCurrentLaundry(accessible[0]);
          await nativeStorage.setItem('selectedLaundryId', accessible[0].id);
        }
      }

      debugLaundry('[LaundryContext] Inicialização concluída com sucesso');
      setLoading(false);
    } catch (err) {
      console.error('[LaundryContext] Erro na inicialização:', err);
      const errorMessage = err instanceof Error ? err.message : 'Erro desconhecido ao carregar dados';
      setError(errorMessage);
      setLoading(false);
      toast({
        title: "Erro ao carregar dados",
        description: errorMessage,
        variant: "destructive",
      });
    } finally {
      initializingRef.current = false;
    }
  }, [fetchAccessibleLaundries, fetchCurrentLaundry, fetchLaundries, fetchUserRoles, selectUserRole, toast]);

  useEffect(() => {
    void initializeLaundryContext();

    // Escutar mudanças de autenticação
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      debugLaundry('[LaundryContext] Auth state changed:', event);
      // Ignorar INITIAL_SESSION — o useEffect mount já cobre a inicialização
      if (event === 'INITIAL_SESSION') return;
      if (event === 'SIGNED_IN' && session) {
        // Após SIGNED_IN o Auth agenda navigate em microtask; adiar init evita corrida
        // com desmontagem da tela de login (Radix + portais) e o erro insertBefore.
        window.setTimeout(() => {
          void initializeLaundryContext();
        }, 0);
      } else if (event === 'SIGNED_OUT') {
        initializingRef.current = false;
        setCurrentLaundry(null);
        setUserRole(null);
        setLaundries([]);
        setIsViewingAllLaundries(false);
        setPanelAccessDenied(false);
        setAuthorizedLaundryIds([]);
        setLoading(false);
        setError(null);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [initializeLaundryContext]);

  const retry = useCallback(() => {
    void initializeLaundryContext();
  }, [initializeLaundryContext]);

  const configureTotemByCNPJ = async (cnpj: string): Promise<boolean> => {
    try {
      const cleanCnpj = cnpj.replace(/\D/g, '');
      // Use security definer RPC to look up laundry by CNPJ (public read removed)
      const queryPromise = supabase
        .rpc('get_laundry_by_cnpj', { _cnpj: cleanCnpj })
        .single();
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('cnpj_lookup_timeout')), 12000)
      );
      const { data, error } = await Promise.race([queryPromise, timeoutPromise]) as Awaited<typeof queryPromise>;

      if (error || !data) {
        console.error('[LaundryContext] CNPJ não encontrado:', cnpj);
        return false;
      }

      // Fetch full laundry record by ID (authenticated users have role-based access)
      const { data: fullLaundry } = await supabase
        .from('laundries')
        .select('*')
        .eq('id', data.id)
        .single();

      const laundryData = fullLaundry || { ...data, is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString() } as Laundry;

      // Evita travar a UI caso o plugin nativo de storage fique pendurado.
      await Promise.race([
        nativeStorage.setItem('totem_laundry_id', data.id),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('storage_timeout')), 4000)),
      ]).catch((storageErr) => {
        console.warn('[LaundryContext] Falha/timeout ao salvar totem_laundry_id, seguindo com estado em memória:', storageErr);
      });

      // Keep admin-selected laundry in sync with totem selection.
      // This avoids reverting to a previously selected "main" laundry after app resume/payment callback.
      await Promise.race([
        nativeStorage.setItem('selectedLaundryId', data.id),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('storage_timeout')), 4000)),
      ]).catch((storageErr) => {
        console.warn('[LaundryContext] Falha/timeout ao salvar selectedLaundryId:', storageErr);
      });
      setCurrentLaundry(laundryData);
      setLaundries([laundryData]);
      debugLaundry('[LaundryContext] Totem configurado com sucesso:', laundryData.name);
      return true;
    } catch (err) {
      console.error('[LaundryContext] Erro ao configurar totem por CNPJ:', err);
      if (err instanceof Error && err.message === 'cnpj_lookup_timeout') {
        toast({
          title: "Tempo esgotado",
          description: "Não foi possível consultar o CNPJ. Verifique a internet do tablet e tente novamente.",
          variant: "destructive",
        });
      }
      return false;
    }
  };

  return (
    <LaundryContext.Provider
      value={{
        currentLaundry,
        userRole,
        isSuperAdmin,
        isAdmin,
        isOwner,
        isManager,
        isOperator,
        canManageUsers,
        requiresReleasePermission,
        authorizedLaundryIds,
        isViewingAllLaundries,
        panelAccessDenied,
        laundries,
        loading,
        error,
        switchLaundry,
        switchToAllLaundries,
        refreshLaundries,
        retry,
        configureTotemByCNPJ,
      }}
    >
      {children}
    </LaundryContext.Provider>
  );
};
