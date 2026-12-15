import { hasNative, type LinkEndpoint } from "./native";

export function DevicesPanel({ endpoints }: { endpoints: LinkEndpoint[] }) {
  return (
    <>
      <div className="section-heading">
        <div>
          <h1>接続</h1>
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
            <p className="muted">Apple TVが見つかりません。</p>
          )
        ) : (
          <p className="muted">
            Apple TVとAVRへの接続はiPhoneアプリで行います。
          </p>
        )}
      </section>
    </>
  );
}
