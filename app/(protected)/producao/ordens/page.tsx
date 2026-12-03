import { redirect } from 'next/navigation'

// A lista de ordens foi separada por linha de produção; o endereço antigo
// continua funcionando e cai em Cadeiras.
export default function OrdensPage() {
  redirect('/producao/ordens/cadeiras')
}
