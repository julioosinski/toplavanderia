import { useState, useEffect } from "react";
import { Link2, Plus, Pencil, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { useLaundry } from "@/hooks/useLaundry";
import { Laundry, AppRole } from "@/types/laundry";
import { getEdgeFunctionErrorMessage } from "@/lib/edgeFunctionError";

interface LaundryAdmin {
  id: string;
  user_id: string;
  role: AppRole;
  profiles: {
    full_name: string | null;
    user_id: string;
  };
  email: string;
}

const getErrorMessage = (error: unknown, fallback = "Erro inesperado") => {
  return error instanceof Error ? error.message : fallback;
};

interface CreateAdminResult {
  success?: boolean;
  error?: string;
  linked_existing?: boolean;
  user?: { id: string; email: string; full_name: string | null };
  administered_laundries?: string[];
}

export const LaundryManagement = () => {
  const { laundries, refreshLaundries, isSuperAdmin } = useLaundry();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editingLaundry, setEditingLaundry] = useState<Laundry | null>(null);
  const [currentTab, setCurrentTab] = useState("info");
  const [formData, setFormData] = useState({
    name: "",
    cnpj: "",
    address: "",
    city: "",
    state: "",
    phone: "",
    email: "",
  });
  const [adminLinkMode, setAdminLinkMode] = useState<"new" | "existing">("new");
  const [adminData, setAdminData] = useState({
    email: "",
    password: "",
    fullName: "",
  });
  const [laundryAdmins, setLaundryAdmins] = useState<LaundryAdmin[]>([]);
  const [uploading, setUploading] = useState(false);

  // Proteção: apenas super admins podem usar este componente
  if (!isSuperAdmin) {
    return null;
  }

  const resetForm = () => {
    setFormData({
      name: "",
      cnpj: "",
      address: "",
      city: "",
      state: "",
      phone: "",
      email: "",
    });
    setAdminData({
      email: "",
      password: "",
      fullName: "",
    });
    setAdminLinkMode("new");
    setEditingLaundry(null);
    setCurrentTab("info");
  };

  const handleEdit = async (laundry: Laundry) => {
    setEditingLaundry(laundry);
    setFormData({
      name: laundry.name,
      cnpj: laundry.cnpj,
      address: laundry.address || "",
      city: laundry.city || "",
      state: laundry.state || "",
      phone: laundry.phone || "",
      email: laundry.email || "",
    });

    // Carregar administradores da lavanderia
    await loadLaundryAdmins(laundry.id);
    setOpen(true);
  };

  const loadLaundryAdmins = async (laundryId: string) => {
    try {
      const { data, error } = await supabase.functions.invoke<{ admins: LaundryAdmin[] }>(
        'list-laundry-admins',
        {
          body: { laundry_id: laundryId },
        }
      );

      if (error) throw error;

      setLaundryAdmins(data?.admins ?? []);
    } catch (error) {
      console.error('Erro ao carregar admins:', error);
    }
  };

  const handleSubmitLaundry = async (e: React.FormEvent) => {
    e.preventDefault();

    try {
      if (editingLaundry) {
        const { error } = await supabase
          .from('laundries')
          .update(formData)
          .eq('id', editingLaundry.id);

        if (error) throw error;

        toast({
          title: "Lavanderia atualizada",
          description: "As informações foram atualizadas com sucesso.",
        });
      } else {
        const { data: newLaundry, error } = await supabase
          .from('laundries')
          .insert([formData])
          .select()
          .single();

        if (error) throw error;

        toast({
          title: "Lavanderia criada",
          description: "Nova lavanderia adicionada com sucesso.",
        });

        setEditingLaundry(newLaundry);
        setCurrentTab("admins");
      }

      await refreshLaundries();
    } catch (error: unknown) {
      toast({
        title: "Erro",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    }
  };

  const handleAddAdmin = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!editingLaundry) {
      toast({
        title: "Erro",
        description: "Salve a lavanderia antes de adicionar administradores.",
        variant: "destructive",
      });
      return;
    }

    const linkingExisting = adminLinkMode === "existing";

    if (!linkingExisting && adminData.password.length < 6) {
      toast({
        title: "Senha obrigatória",
        description: "Use no mínimo 6 caracteres para criar um dono novo.",
        variant: "destructive",
      });
      return;
    }

    try {
      const { data: result, error: invokeError } = await supabase.functions.invoke<CreateAdminResult>('create-user', {
        body: {
          email: adminData.email.trim(),
          role: 'admin',
          laundry_id: editingLaundry.id,
          ...(adminData.fullName.trim() ? { full_name: adminData.fullName.trim() } : {}),
          ...(linkingExisting
            ? { link_existing: true as const }
            : { password: adminData.password }),
        },
      });

      if (invokeError) throw new Error(await getEdgeFunctionErrorMessage(invokeError, 'Erro ao criar administrador'));
      if (!result?.success) throw new Error(result?.error || 'Erro ao criar administrador');

      const displayName =
        result.user?.full_name || adminData.fullName.trim() || result.user?.email || 'Dono';
      const units = result.administered_laundries ?? [];
      const unitsText = units.length > 0 ? units.join(', ') : editingLaundry.name;

      if (result.linked_existing) {
        toast({
          title: "Dono vinculado",
          description: `${displayName} agora administra: ${unitsText}.`,
        });
      } else {
        toast({
          title: "Dono criado",
          description: `${displayName} é dono de ${editingLaundry.name}.`,
        });
      }

      setAdminData({
        email: "",
        password: "",
        fullName: "",
      });
      setAdminLinkMode("new");

      await loadLaundryAdmins(editingLaundry.id);
    } catch (error: unknown) {
      toast({
        title: "Erro",
        description: getErrorMessage(error, "Falha ao criar administrador"),
        variant: "destructive",
      });
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !editingLaundry) return;

    try {
      setUploading(true);

      // Upload para o bucket
      const fileExt = file.name.split('.').pop();
      const fileName = `${editingLaundry.id}-${Date.now()}.${fileExt}`;
      const filePath = fileName;

      const { error: uploadError } = await supabase.storage
        .from('laundry-logos')
        .upload(filePath, file, { upsert: true });

      if (uploadError) throw uploadError;

      // Obter URL pública
      const { data } = supabase.storage
        .from('laundry-logos')
        .getPublicUrl(filePath);

      // Atualizar lavanderia com URL do logo
      const { error: updateError } = await supabase
        .from('laundries')
        .update({ logo_url: data.publicUrl })
        .eq('id', editingLaundry.id);

      if (updateError) throw updateError;

      setEditingLaundry({ ...editingLaundry, logo_url: data.publicUrl });

      toast({
        title: "Logo atualizado",
        description: "O logo foi carregado com sucesso.",
      });

      await refreshLaundries();
    } catch (error: unknown) {
      toast({
        title: "Erro ao fazer upload",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteAdmin = async (userId: string) => {
    if (!confirm("Tem certeza que deseja remover este administrador?")) return;

    try {
      const { error } = await supabase
        .from('user_roles')
        .delete()
        .eq('user_id', userId)
        .eq('laundry_id', editingLaundry?.id);

      if (error) throw error;

      toast({
        title: "Administrador removido",
        description: "O administrador foi removido com sucesso.",
      });

      if (editingLaundry) {
        await loadLaundryAdmins(editingLaundry.id);
      }
    } catch (error: unknown) {
      toast({
        title: "Erro",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Tem certeza que deseja desativar esta lavanderia?")) return;

    try {
      const { error } = await supabase
        .from('laundries')
        .update({ is_active: false })
        .eq('id', id);

      if (error) throw error;

      toast({
        title: "Lavanderia desativada",
        description: "A lavanderia foi desativada com sucesso.",
      });

      await refreshLaundries();
    } catch (error: unknown) {
      toast({
        title: "Erro",
        description: getErrorMessage(error),
        variant: "destructive",
      });
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <CardTitle className="text-base sm:text-lg">Gerenciar Lavanderias</CardTitle>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button onClick={resetForm}>
              <Plus className="mr-2 h-4 w-4" />
              Nova Lavanderia
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                {editingLaundry ? "Editar Lavanderia" : "Nova Lavanderia"}
              </DialogTitle>
              <DialogDescription>
                {currentTab === "info" 
                  ? "Preencha os dados da lavanderia" 
                  : "Gerencie os administradores da lavanderia"}
              </DialogDescription>
            </DialogHeader>

            <Tabs value={currentTab} onValueChange={setCurrentTab}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="info">Dados da Lavanderia</TabsTrigger>
                <TabsTrigger value="admins" disabled={!editingLaundry}>
                  Administradores
                </TabsTrigger>
              </TabsList>

              <TabsContent value="info">
                <form onSubmit={handleSubmitLaundry} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="name">Nome *</Label>
                    <Input
                      id="name"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="cnpj">CNPJ *</Label>
                    <Input
                      id="cnpj"
                      value={formData.cnpj}
                      onChange={(e) => setFormData({ ...formData, cnpj: e.target.value })}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="address">Endereço</Label>
                    <Input
                      id="address"
                      value={formData.address}
                      onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="city">Cidade</Label>
                      <Input
                        id="city"
                        value={formData.city}
                        onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="state">Estado</Label>
                      <Input
                        id="state"
                        value={formData.state}
                        onChange={(e) => setFormData({ ...formData, state: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="phone">Telefone</Label>
                    <Input
                      id="phone"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="email">E-mail</Label>
                    <Input
                      id="email"
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="logo">Logo da Lavanderia</Label>
                    {editingLaundry?.logo_url && (
                      <div className="mb-2">
                        <img 
                          src={editingLaundry.logo_url} 
                          alt="Logo atual" 
                          className="h-20 w-auto object-contain rounded border"
                        />
                      </div>
                    )}
                    <Input
                      id="logo"
                      type="file"
                      accept="image/*"
                      onChange={handleLogoUpload}
                      disabled={uploading}
                    />
                    {uploading && <p className="text-sm text-muted-foreground">Fazendo upload...</p>}
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setOpen(false);
                        resetForm();
                      }}
                    >
                      Cancelar
                    </Button>
                    <Button type="submit">
                      {editingLaundry ? "Salvar" : "Criar e Continuar"}
                    </Button>
                  </div>
                </form>
              </TabsContent>

              <TabsContent value="admins" className="space-y-4">
                <form onSubmit={handleAddAdmin} className="space-y-4 p-4 border rounded-lg">
                  <div className="space-y-2">
                    <h4 className="font-semibold">Dono desta lavanderia</h4>
                    <p className="text-sm text-muted-foreground">
                      Unidade: <strong>{editingLaundry?.name}</strong>
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-lg border p-1">
                    <Button
                      type="button"
                      variant={adminLinkMode === "new" ? "default" : "ghost"}
                      className="h-9"
                      onClick={() => setAdminLinkMode("new")}
                    >
                      <UserPlus className="mr-2 h-4 w-4" />
                      Novo dono
                    </Button>
                    <Button
                      type="button"
                      variant={adminLinkMode === "existing" ? "default" : "ghost"}
                      className="h-9"
                      onClick={() => setAdminLinkMode("existing")}
                    >
                      <Link2 className="mr-2 h-4 w-4" />
                      Vincular existente
                    </Button>
                  </div>

                  <p className="text-sm text-muted-foreground">
                    {adminLinkMode === "existing"
                      ? "Informe o e-mail de quem já é dono em outra unidade. A senha atual não será alterada."
                      : "Primeiro acesso: crie login e senha para o dono desta lavanderia."}
                  </p>

                  <div className="space-y-2">
                    <Label htmlFor="adminEmail">E-mail *</Label>
                    <Input
                      id="adminEmail"
                      type="email"
                      value={adminData.email}
                      onChange={(e) => setAdminData({ ...adminData, email: e.target.value })}
                      required
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="adminName">
                      Nome completo {adminLinkMode === "new" ? "*" : "(opcional)"}
                    </Label>
                    <Input
                      id="adminName"
                      value={adminData.fullName}
                      onChange={(e) => setAdminData({ ...adminData, fullName: e.target.value })}
                      required={adminLinkMode === "new"}
                      maxLength={120}
                    />
                  </div>
                  {adminLinkMode === "new" && (
                    <div className="space-y-2">
                      <Label htmlFor="adminPassword">Senha inicial *</Label>
                      <Input
                        id="adminPassword"
                        type="password"
                        value={adminData.password}
                        onChange={(e) => setAdminData({ ...adminData, password: e.target.value })}
                        required
                        minLength={6}
                        autoComplete="new-password"
                      />
                    </div>
                  )}
                  <Button type="submit" className="w-full">
                    {adminLinkMode === "existing" ? (
                      <>
                        <Link2 className="mr-2 h-4 w-4" />
                        Vincular dono existente
                      </>
                    ) : (
                      <>
                        <UserPlus className="mr-2 h-4 w-4" />
                        Criar novo dono
                      </>
                    )}
                  </Button>
                </form>

                {/* Lista de admins existentes */}
                <div className="space-y-2">
                  <h4 className="font-semibold">Administradores Atuais</h4>
                  {laundryAdmins.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      Nenhum administrador cadastrado
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {laundryAdmins.map((admin) => (
                        <div
                          key={admin.id}
                          className="flex items-center justify-between p-3 border rounded-lg"
                        >
                          <div>
                            <p className="font-medium">{admin.profiles?.full_name || 'Sem nome'}</p>
                            <p className="text-sm text-muted-foreground">{admin.email}</p>
                          </div>
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => handleDeleteAdmin(admin.user_id)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setOpen(false);
                      resetForm();
                    }}
                  >
                    Fechar
                  </Button>
                </div>
              </TabsContent>
            </Tabs>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {laundries.map((laundry) => (
            <div
              key={laundry.id}
              className="flex items-center justify-between p-3 sm:p-4 border rounded-lg gap-2"
            >
              <div>
                <h3 className="font-semibold">{laundry.name}</h3>
                <p className="text-sm text-muted-foreground">CNPJ: {laundry.cnpj}</p>
                {laundry.city && laundry.state && (
                  <p className="text-sm text-muted-foreground">
                    {laundry.city}, {laundry.state}
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => handleEdit(laundry)}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => handleDelete(laundry.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))}
          {laundries.length === 0 && (
            <p className="text-center text-muted-foreground py-8">
              Nenhuma lavanderia cadastrada
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
};
