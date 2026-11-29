import { useEffect, useState } from "react";
import { Outlet, Link, useNavigate, useLocation, Navigate } from "react-router-dom";
import { useLaundry } from "@/hooks/useLaundry";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  LayoutDashboard,
  WashingMachine,
  Users,
  Store,
  BarChart3,
  Settings,
  LogOut,
  ChevronRight,
  Moon,
  Sun,
  Activity,
  Coffee,
  Cpu,
  Sofa,
  Home,
  Key,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useToast } from "@/hooks/use-toast";
import { LaundrySelector } from "@/components/admin/LaundrySelector";
import { NotificationsWidget } from "@/components/admin/NotificationsWidget";
import { PasswordChangeDialog } from "@/components/admin/PasswordChangeDialog";
import { useTheme } from "next-themes";
import type { User } from "@supabase/supabase-js";
import { useLaundryEquipmentFlags } from "@/hooks/useLaundryEquipmentFlags";

type RoleBadgeVariant = "default" | "secondary" | "outline";

type MenuItem = {
  title: string;
  url: string;
  icon: typeof LayoutDashboard;
  operatorAllowed?: boolean;
  adminOnly?: boolean;
  superAdminOnly?: boolean;
  /** Exibe o item só se existir máquina desse tipo na lavanderia atual */
  requiresEquipment?: 'coffee' | 'massage';
};

type MenuGroup = {
  label: string;
  items: MenuItem[];
};

const menuGroups: MenuGroup[] = [
  {
    label: "Operação",
    items: [
      { title: "Dashboard", url: "/admin/dashboard", icon: LayoutDashboard, operatorAllowed: true },
      { title: "Máquinas", url: "/admin/machines", icon: WashingMachine },
      { title: "Vendas", url: "/admin/financeiro", icon: BarChart3, adminOnly: true },
      { title: "Dispositivos", url: "/admin/dispositivos", icon: Activity, superAdminOnly: true },
      { title: "Cardápio Café", url: "/admin/coffee-menu", icon: Coffee, requiresEquipment: 'coffee' },
      { title: "Firmware Café", url: "/admin/coffee-firmware", icon: Cpu, superAdminOnly: true },
      { title: "Poltrona Massagem", url: "/admin/massage-chair", icon: Sofa, requiresEquipment: 'massage' },
    ],
  },
  {
    label: "Sistema",
    items: [
      { title: "Usuários", url: "/admin/users", icon: Users, adminOnly: true },
      { title: "Lavanderias", url: "/admin/laundries", icon: Store, superAdminOnly: true },
      { title: "Configurações", url: "/admin/settings", icon: Settings, superAdminOnly: true },
    ],
  },
];

function AdminSidebar() {
  const location = useLocation();
  const { isSuperAdmin, isAdmin, userRole } = useLaundry();
  const { hasCoffee, hasMassage } = useLaundryEquipmentFlags();
  const isOperatorOnly = userRole === 'operator' && !isAdmin && !isSuperAdmin;

  const filteredGroups = menuGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (isOperatorOnly) return item.operatorAllowed === true;
        if (item.superAdminOnly && !isSuperAdmin) return false;
        if (item.adminOnly && !isAdmin) return false;
        if (item.requiresEquipment === 'coffee' && !hasCoffee) return false;
        if (item.requiresEquipment === 'massage' && !hasMassage) return false;
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <Sidebar collapsible="icon" className="border-r">
      <SidebarContent>
        {filteredGroups.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel className={group.label === "Operação" ? "text-lg font-bold px-4 py-6" : undefined}>
              {group.label === "Operação" ? "Top Automações" : group.label}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => {
                  const isActive =
                    location.pathname === item.url
                    || (item.url !== "/admin/dashboard" && location.pathname.startsWith(item.url));
                  return (
                    <SidebarMenuItem key={item.url}>
                      <SidebarMenuButton asChild isActive={isActive}>
                        <Link to={item.url}>
                          <item.icon className="h-4 w-4" />
                          <span>{item.title}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
    </Sidebar>
  );
}

export default function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { currentLaundry, loading, error, retry, userRole, isSuperAdmin, isAdmin, panelAccessDenied } = useLaundry();
  const isOperatorOnly = userRole === 'operator' && !isAdmin && !isSuperAdmin;
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const { theme, setTheme } = useTheme();

  const getRoleLabel = () => {
    if (userRole === 'super_admin') return 'Super Admin';
    if (userRole === 'admin') return 'Dono';
    if (userRole === 'manager') return 'Gerente';
    if (userRole === 'operator') return 'Operador';
    if (userRole === 'totem_device') return 'Dispositivo totem';
    if (userRole === 'user') return 'Usuário';
    return 'Conta';
  };

  const getRoleBadgeVariant = (): RoleBadgeVariant => {
    if (userRole === 'super_admin') return 'default';
    if (userRole === 'admin' || userRole === 'manager') return 'secondary';
    return 'outline';
  };

  const breadcrumbLabels: Record<string, string> = {
    admin: 'Admin',
    dashboard: 'Dashboard',
    machines: 'Máquinas',
    transactions: 'Vendas',
    financeiro: 'Vendas',
    users: 'Usuários',
    laundries: 'Lavanderias',
    reports: 'Vendas',
    payments: 'Vendas',
    security: 'Segurança',
    settings: 'Configurações',
    'coffee-menu': 'Cardápio Café',
    'coffee-firmware': 'Firmware Café',
    'massage-chair': 'Poltrona Massagem',
    profile: 'Perfil',
    'esp32-diagnostics': 'Dispositivos',
    'ble-diagnostics': 'Dispositivos',
    dispositivos: 'Dispositivos',
  };

  const getBreadcrumbItems = () => {
    const segments = location.pathname.split('/').filter(Boolean);
    const items: { path: string; label: string }[] = [];
    let acc = '';
    for (const seg of segments) {
      acc += `/${seg}`;
      items.push({
        path: acc,
        label: breadcrumbLabels[seg] || seg,
      });
    }
    return items;
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    toast({
      title: "Logout realizado",
      description: "Você saiu do sistema com sucesso.",
    });
    navigate("/auth");
  };

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (error || !user) {
          navigate("/auth", { replace: true });
        } else {
          setUser(user);
        }
      } catch (err) {
        console.error('Auth check error:', err);
        navigate("/auth", { replace: true });
      } finally {
        setAuthChecked(true);
      }
    };
    checkAuth();
  }, [navigate]);

  // Aguardar verificação de autenticação
  if (!authChecked) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }

  // Redirecionar se não autenticado
  if (!user) {
    return null;
  }

  const getUserInitials = () => {
    if (!user?.email) return "U";
    return user.email.substring(0, 2).toUpperCase();
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
        <p className="text-muted-foreground">Carregando dados...</p>
      </div>
    );
  }

  if (panelAccessDenied) {
    return <Navigate to="/no-access" replace />;
  }

  if (isOperatorOnly && location.pathname !== '/admin/dashboard') {
    return <Navigate to="/admin/dashboard" replace />;
  }


  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4 p-8 text-center">
        <div className="text-destructive text-6xl">⚠️</div>
        <h2 className="text-2xl font-bold">Erro ao Carregar</h2>
        <p className="text-muted-foreground max-w-md">{error}</p>
        <div className="flex gap-4 mt-4">
          <Button onClick={retry}>Tentar Novamente</Button>
          <Button variant="outline" onClick={handleSignOut}>Sair</Button>
        </div>
      </div>
    );
  }

  return (
    <SidebarProvider defaultOpen>
      <div className="flex min-h-screen w-full">
        <AdminSidebar />
        
        <div className="flex-1 flex flex-col">
          {/* Header */}
          <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
            <div className="flex h-14 sm:h-16 items-center gap-2 sm:gap-4 px-3 sm:px-6">
              <SidebarTrigger className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8" />
              <Link to="/" className="hidden sm:block">
                <Button variant="ghost" size="icon" title="Início">
                  <Home className="h-4 w-4" />
                </Button>
              </Link>
              
              <nav className="hidden md:flex items-center gap-2 text-sm text-muted-foreground" aria-label="Breadcrumb">
                {getBreadcrumbItems().map((item, index, arr) => (
                  <div key={item.path} className="flex items-center gap-2">
                    {index > 0 && <ChevronRight className="h-4 w-4 shrink-0" />}
                    {index < arr.length - 1 ? (
                      <Link to={item.path} className="hover:text-foreground transition-colors">
                        {item.label}
                      </Link>
                    ) : (
                      <span className="text-foreground font-medium">{item.label}</span>
                    )}
                  </div>
                ))}
              </nav>
              <span className="md:hidden truncate text-sm font-medium">
                {getBreadcrumbItems().at(-1)?.label}
              </span>

              <div className="flex-1" />
              
              <Badge variant={getRoleBadgeVariant()} className="hidden lg:flex">
                {getRoleLabel()}
              </Badge>

              <div className="flex items-center gap-1 sm:gap-3">
                <div className="hidden sm:block"><LaundrySelector /></div>
                <NotificationsWidget />
                
                <Button
                  variant="ghost"
                  size="icon"
                  className="min-h-11 min-w-11 sm:min-h-10 sm:min-w-10"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                >
                  <Sun className="h-5 w-5 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
                  <Moon className="absolute h-5 w-5 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
                </Button>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="rounded-full min-h-11 min-w-11 sm:min-h-10 sm:min-w-10">
                      <Avatar>
                        <AvatarFallback>{getUserInitials()}</AvatarFallback>
                      </Avatar>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56" collisionPadding={12}>
                    <DropdownMenuLabel>
                      <div className="flex flex-col space-y-1">
                        <p className="text-sm font-medium">{user?.email}</p>
                        <p className="text-xs text-muted-foreground">
                          {currentLaundry?.name}
                        </p>
                      </div>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => setPasswordDialogOpen(true)}>
                      <Key className="mr-2 h-4 w-4" />
                      Trocar Senha
                    </DropdownMenuItem>
                    {isSuperAdmin && (
                      <DropdownMenuItem onClick={() => navigate("/admin/settings")}>
                        <Settings className="mr-2 h-4 w-4" />
                        Configurações
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={handleSignOut}>
                      <LogOut className="mr-2 h-4 w-4" />
                      Sair
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <PasswordChangeDialog open={passwordDialogOpen} onOpenChange={setPasswordDialogOpen} />
              </div>
            </div>
            <div className="border-t px-3 py-2 sm:hidden">
              <LaundrySelector />
            </div>
          </header>

          {/* Main Content */}
          <main className="flex-1 p-3 sm:p-6 overflow-auto">
            <Outlet />
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
