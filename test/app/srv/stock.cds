using { shop } from '../db/schema';

// the app's second model; both services have Notes, and each its own key types
@path: '/odata/v4/stock'
service StockService {
  entity Stock as projection on shop.Stock;
  entity Notes as projection on shop.Notes;
}
