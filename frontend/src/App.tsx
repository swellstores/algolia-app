import Sync from './Sync';
import './App.css';

export default function App() {
  return <Sync
    app="Algolia"
    about="Sends the products your store already has. While Sync product changes is on, new changes are sent automatically."
    kinds={[{ label: 'Products', hint: 'Every active product, with its prices, images, stock status and categories.' }]}
    // must match PAGE_SIZES in functions/lib/algolia.ts; the Worker rejects other values
    pageSizes={[10, 100, 200, 500, 1000]}
    defaultPageSize={100}
  />;
}
