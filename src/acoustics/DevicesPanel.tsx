import { hasNative, type LinkEndpoint } from "./native";

export function DevicesPanel({ endpoints }: { endpoints: LinkEndpoint[] }) {
  return (
    <>
      <div className="section-heading">
        <div>
          <p className="eyebrow">CONNECTED DEVICES</p>
          <h1>端末をつなぐ</h1>
        </div>
      </div>
      <section className="panel">
        <h2>Apple TV</h2>
        {hasNative() ? (
          endpoints.length ? (
            <ul>
              {endpoints.map((d) => (
                <li key={d.id}>
                  {d.name}{" "}
                  <span className="muted">
                    {d.paired
                      ? d.online
                        ? "接続できます"
                        : "見つかりません"
                      : "未ペアリング"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              同じネットワークにApple TVが見つかりません。Apple
              TVで受信を開始してください。
            </p>
          )
        ) : (
          <p className="muted">
            Apple TVとAVRへの接続は、iPhoneアプリの中で使えます。
          </p>
        )}
        <p className="muted">
          ペアリングはiPhoneアプリの「機器」で、Apple
          TVの画面のQRコードを読み取って行います。結果と原音はこの端末に保存し、外部のサーバーへは送りません。
        </p>
      </section>
    </>
  );
}
