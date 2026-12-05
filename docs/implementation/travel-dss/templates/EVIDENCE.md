# Evidence template — chưa có kết quả thực thi

## Identity

- run_id / phase / task / gates / requirement case IDs:
- started_at / ended_at / timezone:
- executor / reviewer:
- result PASS / FAIL / NOT_RUN / BLOCKED / UNKNOWN_OUTCOME:

## Inputs được pin

- code_sha / dirty input fingerprint / scoped file hashes:
- build/executable/dist/container artifact hash thực chạy:
- input fingerprints trước/sau run và kết quả ổn định inputs:
- contract/policy/schema/migration revisions:
- dataset/base/candidate/enrichment/boundary revisions:
- graph/profile/provider mode/cache state:
- runtime versions / hardware / environment target fingerprint:
- config hash và cách giữ secrets riêng:

## Command thực chạy

```text
Ghi exact invocation đã thực hiện, cwd và tham số không nhạy cảm.
Secret dùng tên biến/ref, không chép giá trị.
```

- Exit code / signal / timeout / process identity:
- Assertion/test count thực chạy; skipped count và lý do:
- Expected behavior và observed behavior:
- Artifact/report locator, byte size, checksum:
- durability LOCAL_ONLY / REMOTE_VERIFIED, durable locator và last retrieval check:
- Relevant output excerpt đã lọc:

## Kết luận và giới hạn

- Claim cụ thể được chứng minh:
- Điều gì chưa được chứng minh:
- Counterexample/seed để reproduce nếu fail:
- Unknown outcome cần reconcile bằng receipt nào:
- Reuse được khi inputs nào không đổi:
- Supersedes/replaces evidence ID nào, vì sao:

Một test suite zero tests hoặc scenario module được import nhưng không gọi không chứng minh behavior. Mock/synthetic results không được đổi nhãn thành provider/live acceptance.
