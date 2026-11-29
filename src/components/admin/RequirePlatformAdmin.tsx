import { useLaundry } from '@/hooks/useLaundry';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Shield } from 'lucide-react';
import { Link } from 'react-router-dom';

interface RequirePlatformAdminProps {
  children: React.ReactNode;
}

/**
 * Bloqueia donos da lavanderia e operadores — área exclusiva do administrador da plataforma.
 */
export function RequirePlatformAdmin({ children }: RequirePlatformAdminProps) {
  const { isSuperAdmin, loading } = useLaundry();

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary" />
      </div>
    );
  }

  if (isSuperAdmin) {
    return <>{children}</>;
  }

  return (
    <div className="max-w-lg mx-auto py-12">
      <Card>
        <CardHeader className="text-center">
          <Shield className="mx-auto mb-2 h-12 w-12 text-muted-foreground" />
          <CardTitle>Acesso restrito</CardTitle>
          <CardDescription>
            Configurações, firmware ESP32 e diagnóstico de dispositivos são exclusivos do{' '}
            <strong>administrador da plataforma</strong>. Donos e operadores continuam com
            dashboard, máquinas, transações e relatórios das lavanderias autorizadas.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center">
          <Button asChild variant="default">
            <Link to="/admin/dashboard">Voltar ao dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}