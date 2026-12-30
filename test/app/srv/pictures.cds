using { shop } from '../db/schema';

// rows with images
@path: '/odata/v4/pictures'
service PictureService {
  entity Products as projection on shop.Products;
  entity Parts as projection on shop.Parts;
}

annotate PictureService.Products with { modifiedAt @odata.etag };
