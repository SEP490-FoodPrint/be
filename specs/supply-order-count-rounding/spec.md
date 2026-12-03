# Spec: Làm tròn trần đơn vị đếm (count) cho yêu cầu nhập hàng Đợt 2

## Mục tiêu

- Ở Đợt 2 của luồng tính nhu cầu nguyên liệu tươi (`fresh-demand.service.ts`), các nguyên liệu thuộc nhóm đơn vị đếm (`count`: quả, cái, gói...) sau khi cộng đủ `quantity + carryOverQuantity + sampleCompensationQuantity` vào `orderQuantity` phải được làm tròn trần (`Math.ceil`) ở `roundedOrderQuantity`.
- Giữ nguyên `orderQuantity` gốc chưa làm tròn để FE hiển thị `sub detail`.
- Bước validate tạo đơn hàng (`supplier-onboarding.service.ts`) đối chiếu `item.quantity` với `expected.roundedOrderQuantity ?? expected.orderQuantity`.

## Tiêu chí nghiệm thu

- `isCountUnit` phân biệt đúng đơn vị đếm và `mass`/`volume`.
- Đợt 2 + `count`: `213.5` -> `roundedOrderQuantity = 214`, `orderQuantity = 213.5`.
- Đợt 2 + `mass`/`volume` và Đợt 1: giữ nguyên `orderQuantity`.
